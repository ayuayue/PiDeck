use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum Schedule {
    Interval { minutes: u32 },
    Once { date: String, time: String },
    Weekly { days: Vec<u8>, time: String },
}

impl Schedule {
    pub(super) fn next(&self, now: i64) -> Result<i64, String> {
        let time = match self {
            Self::Interval { minutes } => {
                if !(1..=43200).contains(minutes) {
                    return Err("执行间隔应为 1 到 43200 分钟".into());
                }
                return Ok(now + i64::from(*minutes) * 60_000);
            }
            Self::Once { time, .. } | Self::Weekly { time, .. } => time,
        };
        if time.len() != 5 || !time.is_ascii() || time.as_bytes()[2] != b':' || &time[..2] > "23" {
            return Err("时间格式应为 HH:MM".into());
        }
        // 复用内置 SQLite 的系统时区转换。按本地日历逐天找，不按 24 小时累加；
        // 回转校验可排除不存在的日期和夏令时跳过的分钟。
        let db = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let local = |date: &str| -> Result<Option<i64>, String> {
            let stamp = format!("{date} {time}");
            db.query_row(
                "SELECT CASE WHEN strftime('%Y-%m-%d %H:%M',?1,'utc','localtime')=?1
                 THEN unixepoch(?1,'utc')*1000 END",
                [&stamp],
                |row| row.get(0),
            )
            .map_err(|e| e.to_string())
        };
        match self {
            Self::Once { date, .. } => local(date)?
                .filter(|t| *t > now)
                .ok_or_else(|| "请选择有效的未来日期和时间".into()),
            Self::Weekly { days, .. } => {
                if days.is_empty() || days.len() > 7 || days.iter().any(|d| *d > 6) {
                    return Err("请至少选择一个执行日".into());
                }
                for offset in 0..=14 {
                    let (date, day): (String, u8) = db
                        .query_row(
                            "SELECT date(?1,'unixepoch','localtime',?2),
                         CAST(strftime('%w',?1,'unixepoch','localtime',?2) AS INTEGER)",
                            params![now / 1000, format!("+{offset} days")],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .map_err(|e| e.to_string())?;
                    if days.contains(&day)
                        && let Some(next) = local(&date)?
                        && next > now
                    {
                        return Ok(next);
                    }
                }
                Err("请输入有效的本地时间（HH:MM）".into())
            }
            Self::Interval { .. } => unreachable!(),
        }
    }
}
