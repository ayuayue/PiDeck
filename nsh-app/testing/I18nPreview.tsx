import { mount, Text, View } from "nsh";
import { applyLanguage, displayLanguage, tr } from "../ui/i18n";

function Preview() {
  return <View>
    <View testID="language-system" role="button" onPress={() => applyLanguage("system")}><Text>System</Text></View>
    <View testID="language-zh-CN" role="button" onPress={() => applyLanguage("zh-CN")}><Text>简体中文</Text></View>
    <View testID="language-en" role="button" onPress={() => applyLanguage("en")}><Text>English</Text></View>
    <Text testID="translated">{tr("新建会话")}</Text>
    <Text testID="language">{displayLanguage()}</Text>
    <Text testID="unchanged">用户内容：Keep this 原文</Text>
  </View>;
}
mount(() => <Preview />);
