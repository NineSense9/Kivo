import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/app.css";
import "./styles/bot.css";
import "./styles/studio.css";
import "./styles/fleet.css";
import "./styles/desktop.css";
import "./styles/reading.css";
import { KivoProvider } from "./lib/store";
import { useHashRoute } from "./lib/router";
import { ConsoleApp } from "./views/ConsoleApp";
import { PetView } from "./views/PetView";
import { PopoverView } from "./views/PopoverView";
import { CuaOverlayView } from "./views/CuaOverlayView";
import { SpriteSheet } from "./components/pixel/SpriteSheet";

function App() {
  const [route, navigate] = useHashRoute();
  if (route[0] === "pet") return <PetView />;
  if (route[0] === "popover") return <PopoverView />;
  if (route[0] === "cua-overlay") return <CuaOverlayView />;
  if (route[0] === "sprites") return <SpriteSheet />;
  return <ConsoleApp route={route} navigate={navigate} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <KivoProvider>
      <App />
    </KivoProvider>
  </StrictMode>
);

import "./styles/experience.css";
import "./styles/voice.css";
import "./styles/cua.css";
