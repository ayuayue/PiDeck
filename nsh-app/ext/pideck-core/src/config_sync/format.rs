use super::{MAX_BYTES, Preferences, Snapshot};
use base64::prelude::*;
use ring::{aead, pbkdf2};
use serde::{Deserialize, Serialize};
use std::num::NonZeroU32;

const INVALID: &str = "不是受支持的 PiDeck 配置文件，或文件已损坏";
const AAD: &[u8] = b"PiDeck/v1/PBKDF2-SHA256:600000/AES-256-GCM";

// The plaintext variant cannot carry a provider or Auth even on a malicious input.
#[derive(Serialize, Deserialize)]
#[serde(tag = "format", deny_unknown_fields)]
enum Envelope {
    #[serde(rename = "pideck-preferences-v1")]
    Plain { preferences: Preferences },
    #[serde(rename = "pideck-encrypted-v1")]
    Encrypted {
        salt: [u8; 16],
        nonce: [u8; 12],
        ciphertext: String,
    },
}

fn key(password: &str, salt: &[u8]) -> Result<aead::LessSafeKey, String> {
    let mut bytes = [0; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(600_000).unwrap(),
        salt,
        password.as_bytes(),
        &mut bytes,
    );
    aead::UnboundKey::new(&aead::AES_256_GCM, &bytes)
        .map(aead::LessSafeKey::new)
        .map_err(|_| "初始化加密失败".into())
}

pub(super) fn require_password(password: &str) -> Result<(), String> {
    if password.trim().chars().count() < 8 {
        return Err("请设置至少 8 个字符的加密密码".into());
    }
    Ok(())
}

pub(super) fn encode(data: &Snapshot, password: &str) -> Result<Vec<u8>, String> {
    let envelope = if password.is_empty() && data.providers.is_empty() && data.auth.is_empty() {
        Envelope::Plain {
            preferences: data.preferences.clone().ok_or("没有可导出的配置")?,
        }
    } else {
        require_password(password)?;
        let mut salt = [0; 16];
        let mut nonce = [0; 12];
        getrandom::fill(&mut salt).map_err(|_| "生成随机盐失败")?;
        getrandom::fill(&mut nonce).map_err(|_| "生成随机数失败")?;
        let mut bytes = serde_json::to_vec(data).map_err(|_| INVALID)?;
        key(password, &salt)?
            .seal_in_place_append_tag(
                aead::Nonce::assume_unique_for_key(nonce),
                aead::Aad::from(AAD),
                &mut bytes,
            )
            .map_err(|_| "加密失败")?;
        Envelope::Encrypted {
            salt,
            nonce,
            ciphertext: BASE64_STANDARD.encode(bytes),
        }
    };
    let bytes = serde_json::to_vec(&envelope).map_err(|_| INVALID)?;
    if bytes.len() > MAX_BYTES {
        return Err("配置超过 900 KiB，请减少导出范围".into());
    }
    Ok(bytes)
}

pub(super) fn decode(bytes: &[u8], password: &str, github: bool) -> Result<Snapshot, String> {
    if bytes.len() > MAX_BYTES {
        return Err(INVALID.into());
    }
    match serde_json::from_slice(bytes).map_err(|_| INVALID)? {
        Envelope::Plain { preferences } if !github && password.is_empty() => Ok(Snapshot {
            preferences: Some(preferences),
            ..Snapshot::default()
        }),
        Envelope::Plain { .. } => Err("需要加密的 PiDeck 配置文件".into()),
        Envelope::Encrypted {
            salt,
            nonce,
            ciphertext,
        } => {
            if password.is_empty() {
                return Err("请输入配置文件的解密密码".into());
            }
            let mut bytes = BASE64_STANDARD.decode(ciphertext).map_err(|_| INVALID)?;
            let plain = key(password, &salt)?
                .open_in_place(
                    aead::Nonce::assume_unique_for_key(nonce),
                    aead::Aad::from(AAD),
                    &mut bytes,
                )
                .map_err(|_| "密码错误或配置文件已损坏")?;
            serde_json::from_slice(plain).map_err(|_| INVALID.into())
        }
    }
}
