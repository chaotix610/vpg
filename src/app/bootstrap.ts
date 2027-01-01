import { createApp } from "vue";
import App from "./App.vue";
import { loadSavedBindings } from "@/input/controls";
import { loadSavedAudioSettings } from "@/audio/menuAudio";
import { loadSavedArenas } from "@/save/arenaStore";
import { loadSavedCharacters } from "@/save/characterStore";
import { startPlayerData } from "@/save/playerData";
import "@/ui/global.css";

/** Restore player preferences, saved arenas and saved characters before mounting the menus. */
export async function bootstrap(): Promise<void> {
  loadSavedBindings();
  loadSavedAudioSettings();
  await startPlayerData();
  await loadSavedArenas();
  loadSavedCharacters();
  createApp(App).mount("#app");
}
