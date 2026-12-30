import { mount, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { windowTransition } from "../ui/plugins/motion";
import { MOTION_PLUGIN } from "../ui/plugins/registry";
import { createWorkbench } from "../ui/workbench";

function Preview() {
  const wb = createWorkbench();
  const opacity = windowTransition(wb);
  wb.plugins.load({ settings: { theme: "bright-white", uiPluginPrefs: { [MOTION_PLUGIN]: { enabled: true, choice: "ultimate" } } } });
  return <View style={{ flex: 1, opacity }}><Text>{wb.plugins.level("window")}</Text></View>;
}

// Keep the test host alive so the driver can verify that the last window closed.
Application.setQuitMode("explicit");
mount(() => <Window id="main" closeOnPress={false}><Preview /></Window>);
