# 连接与鉴权

确认需要访问的**本机实例**、端口和用户授权。在该实例的连接设置中核对服务是否启用。不要扫描其他配置或猜测端口。

在同一 Bash 会话中，将本机令牌和端口安全地赋给示例变量 $PIDECK_TOKEN 和 $PIDECK_PORT。以下函数仅访问本机回环地址，鉴权头从标准输入传入，不跟随重定向。**不要开启命令跟踪**、打印令牌或把令牌写进 URL、日志、脚本或共享文件。

```bash
set +x
set -o pipefail
pideck_api() {
  [[ $PIDECK_PORT =~ ^[1-9][0-9]{0,4}$ ]] && (( PIDECK_PORT <= 65535 )) || return 2
  [[ $PIDECK_TOKEN =~ ^[[:graph:]]+$ ]] || return 2
  local path=$1
  [[ $path == /api/state || $path =~ ^/api/sessions/[a-zA-Z0-9_%.-]+/(messages|prompt)$ ]] || return 2
  local -a options=()
  case "$path" in
    /api/state|/api/sessions/*/messages) ;;
    /api/sessions/*/prompt) options=(-H "Content-Type: application/json; charset=utf-8" --data-binary @msg.json) ;;
    *) return 2 ;;
  esac
  printf 'Authorization: Bearer %s\n' "$PIDECK_TOKEN" |
    curl -q --silent --show-error --fail-with-body --noproxy '*' -H @- --globoff "${options[@]}" "http://127.0.0.1:$PIDECK_PORT$path"
}
```

仅使用下列文档中的固定路径和选项，不把消息内容拼成命令。连接失败或鉴权被拒时核对实例和令牌。使用完毕**清除临时凭据**。
