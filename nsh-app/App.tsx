import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { AppShell } from "./ui/AppShell";
import { createWorkbench } from "./ui/workbench";

function App() {
  const wb = createWorkbench();
  wb.refresh();
  return <AppShell wb={wb} />;
}

mount(() => (
  <Window
    id="main"
    defaultSize={{ width: 1440, height: 900 }}
    minSize={{ width: 1040, height: 640 }}
    titleBar={{ style: "hidden", height: 42 }}
  >
    <App />
  </Window>
));