import { cleanup, Image, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import { Coffee, ExternalLink, RefreshCw } from "nsh-icon-lucide";
import wechat from "../assets/wechat_pay.png";
import type { CommerceApi, PaymentTicket } from "./api";
import { tr } from './i18n';
import { Icon } from "./icon";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { CONTROL, GAP, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { Spinner } from "./widgets";

const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.related } as const;
const caption = { fontSize: TYPE.caption, lineHeight: 18 } as const;
const title = { fontSize: TYPE.body, lineHeight: 20, fontWeight: 600 } as const;
const codeStyle = { width: 184, height: 184, objectFit: "contain", flexShrink: 0 } as const;

function Checkout(props: {
  api: CommerceApi; p: Palette; order: PaymentTicket; amount?: number;
  onPaid?: () => void; onClose: () => void;
}) {
  const { api, p, order } = props;
  const support = props.amount === undefined;
  const status = signal(order.status);
  const warning = signal("");
  const openError = signal("");
  const pending = () => status() === "pending";
  let disposed = false;
  let timer = 0;
  const deadline = order.expiresAt ? order.expiresAt * 1000 : Date.now() + (support ? 5 : 15) * 60_000;
  function schedule() {
    if (status() === "paid") props.onPaid?.();
    else if (pending()) timer = setTimeout(poll, support ? 5000 : 3000);
  }
  async function poll() {
    try {
      const result = await api.status(order.ticket);
      if (disposed) return;
      status.set(result.status);
      warning.set("");
    } catch {
      if (disposed) return;
      warning.set("暂时无法查询，正在重试。已付款请勿重复支付。");
    }
    if (pending() && Date.now() >= deadline) status.set("expired");
    schedule();
  }
  cleanup(() => {
    disposed = true;
    clearTimeout(timer);
    void api.close(order.ticket).catch(() => {});
  });
  timer = setTimeout(schedule, 0);
  return (
    <View style={{ ...row, gap: GAP.block }}>
      <If when={pending() && !!order.qr}>
        <Image src={order.qr} accessibilityLabel={tr(support ? "爱猹收打赏码" : "TokenDance 充值码")} style={codeStyle}
          onError={() => openError.set("二维码加载失败，请尝试打开支付宝。")} />
      </If>
      <View style={{ flex: 1, minWidth: 160, alignItems: "flex-start", gap: GAP.related }}>
        <Text style={{ ...title, color: status() === "paid" ? p.success : p.inkStrong }}>
          {status() === "paid" ? (support ? tr("已收到打赏，谢谢支持！") : tr("¥%{amount} 已到账", { amount: props.amount ?? "" }))
            : pending() ? (support ? tr("支付宝扫码打赏") : tr("扫码充值 ¥%{amount}", { amount: props.amount ?? "" }))
            : tr(status() === "expired" ? "支付码已过期" : "支付未完成")}
        </Text>
        <If when={pending()}>
          <Text style={{ ...caption, color: p.graphite }}>{tr(support ? "通过爱猹收支付，到账后自动更新。" : "请核对支付页金额，到账后自动刷新余额。")}</Text>
          <If when={order.canOpen}>
            <Btn p={p} label="打开支付宝" icon={ExternalLink} onPress={() => {
              openError.set("");
              void api.open(order.ticket).catch(() => { if (!disposed) openError.set("无法打开支付宝，请用手机扫码。"); });
            }} />
          </If>
          <If when={!!warning() || !!openError()}><Text style={{ ...caption, color: p.warning }}>{tr(openError() || warning())}</Text></If>
        </If>
        <If when={!pending() && status() !== "paid"}>
          <Text style={{ ...caption, color: p.graphite }}>{tr("若已付款，请先核对支付记录，避免重复支付。")}</Text>
        </If>
        <Btn p={p} small tone="ghost" label="关闭支付" onPress={props.onClose} />
      </View>
    </View>
  );
}

export function SupportAuthor(props: { p: Palette; api?: CommerceApi }) {
  const { p, api } = props;
  const watcha = signal(false);
  const order = signal<PaymentTicket | null>(null);
  const error = signal("");
  let revision = 0;
  cleanup(() => { revision++; });
  async function select(alipay: boolean) {
    const current = ++revision;
    order.set(null);
    error.set("");
    watcha.set(alipay);
    if (!alipay || !api) return;
    try {
      const ticket = await api.watcha();
      if (revision !== current) return void api.close(ticket.ticket).catch(() => {});
      order.set(ticket);
    } catch (err) {
      if (revision === current) error.set(String(err));
    }
  }
  return (
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.xl, maxWidth: LAYOUT.contentMax, gap: GAP.block }}>
        <View style={row}>
          <Icon icon={Coffee} size={20} style={{ color: p.brand }} />
          <Text style={{ fontSize: TYPE.title, fontWeight: 600, color: p.inkStrong }}>{tr("请作者喝杯咖啡")}</Text>
        </View>
        <Text style={{ ...caption, color: p.graphite }}>{tr("如果 PiDeck 帮你节省了时间，欢迎随心打赏。感谢你支持我继续开发和维护它。")}</Text>
        <Card p={p} style={{ padding: SPACE.panel, gap: GAP.block }}>
          <Tabs accessibilityLabel={tr("打赏方式")} style={{ flexDirection: "row", alignSelf: "flex-start", backgroundColor: p.ash, padding: SPACE.xs, borderRadius: RADIUS.control }}
            indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
            {([[false, "微信赞赏"], [true, "支付宝 · 爱猹收"]] as const).map(([alipay, label]) => (
              <Tab selected={watcha() === alipay} accessibilityLabel={tr(label)} onPress={() => {
                if (watcha() !== alipay && api) void select(alipay);
              }} style={{ height: CONTROL.sm, paddingHorizontal: SPACE.md, justifyContent: "center" }}>
                <Text style={{ ...caption, color: watcha() === alipay ? p.inkStrong : p.slate }}>{tr(label)}</Text>
              </Tab>
            ))}
          </Tabs>
          <If when={!watcha()}>
            <View style={{ ...row, gap: GAP.section }}>
              <Image src={wechat} accessibilityLabel={tr("作者微信赞赏码")} style={{ ...codeStyle, width: 220, height: 224, borderRadius: RADIUS.control }} />
              <View style={{ flex: 1, minWidth: 160, gap: GAP.related }}>
                <Text style={{ ...title, color: p.inkStrong }}>{tr("微信扫一扫")}</Text>
                <Text style={{ ...caption, color: p.graphite }}>{tr("扫码后选择金额，在微信里确认赞赏。")}</Text>
              </View>
            </View>
          </If>
          <If when={watcha() && !order() && !error()}><Spinner p={p} size={18} /></If>
          <If when={!!error()}>
            <View style={row}>
              <Text style={{ ...caption, color: p.danger }}>{error()}</Text>
              <Btn p={p} small label="重新加载" onPress={() => void select(true)} />
            </View>
          </If>
          <If when={!!order()}>{() => <Checkout p={p} api={api!} order={order()!} onClose={() => void select(false)} />}</If>
        </Card>
      </View>
    </Scroll>
  );
}

export function TokenDancePanel(props: {
  p: Palette; api: CommerceApi; connected: boolean; dirty: boolean; onInstalled: (count: number) => void;
}) {
  const { p, api } = props;
  const page = signal<"home" | "browser" | "code" | "key" | "amount" | "pay">("home");
  const busy = signal("");
  const error = signal("");
  const input = signal("");
  const balance = signal<number | null>(null);
  const account = signal<{ account: string; mask: string } | null>(null);
  const order = signal<PaymentTicket | null>(null);
  let flow = "";
  let timer = 0;
  let disposed = false;
  let revision = 0;
  function stop() {
    revision++;
    clearTimeout(timer);
    if (flow) void api.cancel(flow).catch(() => {});
    flow = "";
  }
  cleanup(() => { disposed = true; stop(); });
  function reset() {
    stop();
    error.set("");
    busy.set("");
    input.set("");
    order.set(null);
    account.set(null);
    page.set("home");
  }
  async function run(label: string, work: () => Promise<void>) {
    if (disposed || busy()) return;
    const current = revision;
    error.set("");
    busy.set(label);
    try { await work(); }
    catch (err) {
      if (disposed || current !== revision) return;
      if (flow) reset();
      error.set(String(err));
    } finally { if (!disposed && current === revision) busy.set(""); }
  }
  function installed(count: number) {
    flow = "";
    if (!disposed) { reset(); props.onInstalled(count); }
  }
  function finish() {
    const current = flow;
    void run("正在确认授权…", async () => {
      const result = await api.finish(current, input().trim() || undefined);
      if (disposed || current !== flow) return;
      if ("count" in result) installed(result.count);
      else timer = setTimeout(finish, 1000);
    });
  }
  function authorize(manual: boolean) {
    void run("正在打开浏览器…", async () => {
      const result = await api.start(manual);
      if (disposed) return void api.cancel(result.flow).catch(() => {});
      flow = result.flow;
      const paste = manual || result.manual;
      page.set(paste ? "code" : "browser");
      if (!paste) timer = setTimeout(finish, 800);
    });
  }
  function refresh() {
    void run("正在查询余额…", async () => {
      const result = await api.balance();
      if (!disposed) balance.set(result.balance);
    });
  }
  const validAmount = () => /^[1-9][0-9]{0,5}$/.test(input().trim()) && Number(input()) <= 100000;
  function create() {
    if (!validAmount() || !account()) return;
    void run("正在创建订单…", async () => {
      const amount = Number(input());
      const result = await api.create(account()!.account, amount);
      if (disposed) return void api.close(result.ticket).catch(() => {});
      input.set(String(amount));
      order.set(result);
      page.set("pay");
    });
  }
  return (
    <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
      <If when={page() === "home"}>
        <View style={row}>
          <Text style={{ ...title, color: p.inkStrong }}>{tr("词元跳动")}</Text>
          <Text style={{ ...caption, color: p.graphite }}>{props.connected ? tr("已连接") : "tokendance.space"}</Text>
          <If when={balance() !== null}><Text style={{ ...title, color: p.success }}>{tr("余额 ¥%{amount}", { amount: balance()?.toFixed(2) ?? "" })}</Text></If>
        </View>
        <If when={props.connected}>
          <View style={row}>
            <Btn p={p} tone="primary" label="充值" disabled={!!busy()} onPress={() => void run("正在核对账户…", async () => {
              const result = await api.account();
              if (!disposed) { account.set(result); page.set("amount"); }
            })} />
            <Btn p={p} label="查询余额" disabled={!!busy()} onPress={refresh} />
            <Btn p={p} icon={RefreshCw} label="同步模型" disabled={!!busy() || props.dirty} onPress={() => void run("正在同步…", async () => installed((await api.sync()).count))} />
          </View>
        </If>
        <If when={!props.connected}>
          <Text style={{ ...caption, color: p.graphite }}>{tr("授权后将密钥和模型目录保存到本机 pi 配置，不更改默认模型。")}</Text>
        </If>
        <View style={row}>
          <Btn p={p} label={props.connected ? "重新授权" : "浏览器授权"} tone={props.connected ? "ghost" : "primary"} disabled={!!busy() || props.dirty} onPress={() => authorize(false)} />
          <Btn p={p} tone="ghost" label="手动授权码" disabled={!!busy() || props.dirty} onPress={() => authorize(true)} />
          <Btn p={p} tone="ghost" label="填写 API Key" disabled={!!busy() || props.dirty} onPress={() => { error.set(""); page.set("key"); }} />
        </View>
        <If when={props.dirty}><Text style={{ ...caption, color: p.warning }}>{tr("请先保存或还原模型修改，再同步或重新连接。")}</Text></If>
      </If>
      <If when={page() === "browser"}>
        <Text style={{ ...caption, color: p.graphite }}>{tr("请在浏览器确认授权，完成后会自动连接。无法返回时，可取消后改用手动授权码。")}</Text>
      </If>
      <If when={page() === "code" || page() === "key"}>
        <Text style={{ ...caption, color: p.graphite }}>
          {page() === "key"
            ? tr(props.connected ? "填写 TokenDance API Key，确认后替换当前密钥。" : "填写 TokenDance API Key。")
            : tr(props.connected ? "粘贴浏览器中显示的一次性授权码，确认后替换当前密钥。" : "粘贴浏览器中显示的一次性授权码。")}
        </Text>
        <Input masked accessibilityLabel={tr("TokenDance 凭据")} value={input()} onChange={({ value }) => input.set(value)} style={inputStyle(p)} />
        <View style={row}>
          <Btn p={p} label="确认接入" tone="primary" disabled={!input().trim() || !!busy()} onPress={() => {
            if (page() === "code") finish();
            else void run("正在接入…", async () => installed((await api.install(input().trim())).count));
          }} />
        </View>
      </If>
      <If when={page() === "amount"}>
        <Text style={{ ...title, color: p.inkStrong }}>{tr("充值到 TokenDance · %{mask}", { mask: account()?.mask ?? "" })}</Text>
        <Text style={{ ...caption, color: p.graphite }}>{tr("请核对密钥尾号，输入 1 至 100000 元的整数金额。确认后生成支付码。")}</Text>
        <View style={row}>
          <Input accessibilityLabel={tr("充值金额")} placeholder={tr("金额（元）")} value={input()} onChange={({ value }) => { if (!busy()) input.set(value); }} style={{ ...inputStyle(p), flex: 1, minWidth: 100 }} />
          <Btn p={p} tone="primary" label="确认创建订单" disabled={!!busy() || !validAmount()} onPress={create} />
        </View>
      </If>
      <If when={page() === "pay" && !!order()}>{() => <Checkout p={p} api={api} order={order()!} amount={Number(input())} onPaid={refresh} onClose={reset} />}</If>
      <If when={page() !== "home" && page() !== "pay"}>
        <View style={row}><Btn p={p} small label="取消" disabled={!!busy()} onPress={reset} /></View>
      </If>
      <If when={!!busy() && page() !== "browser"}><Text style={{ ...caption, color: p.graphite }}>{tr(busy())}</Text></If>
      <If when={!!error()}><Text style={{ ...caption, color: p.danger }}>{error()}</Text></If>
    </Card>
  );
}
