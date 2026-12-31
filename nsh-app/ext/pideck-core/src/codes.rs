use base64::prelude::*;
use qrcodegen::{QrCode, QrCodeEcc};

pub(crate) fn nonce() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "系统随机数不可用")?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(bytes))
}

pub(crate) fn qr(url: &str) -> Result<String, String> {
    let code = QrCode::encode_text(url, QrCodeEcc::Medium).map_err(|_| "地址过长")?;
    let side = (code.size() + 8) * 6;
    let mut pixels = Vec::with_capacity((side * side) as usize);
    for y in 0..side {
        for x in 0..side {
            pixels.push(if code.get_module(x / 6 - 4, y / 6 - 4) {
                0
            } else {
                255
            });
        }
    }
    let mut bytes = Vec::new();
    png::Encoder::new(&mut bytes, side as u32, side as u32)
        .write_header()
        .and_then(|mut out| out.write_image_data(&pixels))
        .map_err(|_| "二维码生成失败")?;
    Ok(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}
