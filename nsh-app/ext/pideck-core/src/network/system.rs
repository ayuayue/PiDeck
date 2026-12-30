fn manual_proxy<'a>(server: &'a str, protocol: &str) -> Option<&'a str> {
    // Windows 支持单地址或按目标协议配置；不能把仅用于 http 的规则套给 https。
    let server = server.trim();
    if !server.contains('=') {
        return (!server.is_empty()).then_some(server);
    }
    server.split(';').find_map(|entry| {
        let (scheme, address) = entry.split_once('=')?;
        let address = address.trim();
        (scheme.trim().eq_ignore_ascii_case(protocol) && !address.is_empty()).then_some(address)
    })
}

#[cfg(windows)]
pub(super) fn system_proxy(protocol: &str) -> Option<String> {
    // 仅取当前用户启用的手动代理，不执行 PAC 或自动发现。
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            key: isize,
            subkey: *const u16,
            name: *const u16,
            flags: u32,
            kind: *mut u32,
            data: *mut std::ffi::c_void,
            bytes: *mut u32,
        ) -> i32;
    }
    const HKCU: isize = 0x80000001u32 as i32 as isize;
    const DWORD: u32 = 0x10;
    const SZ: u32 = 2;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let key = wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut enabled = 0u32;
    let mut bytes = 4;
    let mut server = [0u16; 2048];
    // SAFETY: 键和名称在调用期间为以零结尾的宽字符串；限制类型并传入实际缓冲区字节数。
    unsafe {
        if RegGetValueW(
            HKCU,
            key.as_ptr(),
            wide("ProxyEnable").as_ptr(),
            DWORD,
            std::ptr::null_mut(),
            (&raw mut enabled).cast(),
            &mut bytes,
        ) != 0
            || enabled == 0
        {
            return None;
        }
        bytes = std::mem::size_of_val(&server) as u32;
        if RegGetValueW(
            HKCU,
            key.as_ptr(),
            wide("ProxyServer").as_ptr(),
            SZ,
            std::ptr::null_mut(),
            server.as_mut_ptr().cast(),
            &mut bytes,
        ) != 0
        {
            return None;
        }
    }
    let end = server.iter().position(|c| *c == 0)?;
    let server = String::from_utf16(&server[..end]).ok()?;
    manual_proxy(&server, protocol).map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manual_system_proxy_by_protocol() {
        assert_eq!(
            manual_proxy(" proxy.example:3128 ", "https"),
            Some("proxy.example:3128")
        );
        assert_eq!(
            manual_proxy("http=a; HTTPS = b:443 ;ftp=c", "https"),
            Some("b:443")
        );
        assert_eq!(manual_proxy("http=only;https= ", "https"), None);
    }
}
