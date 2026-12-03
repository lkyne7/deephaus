import type { NetworkState } from "expo-network";
import type { AppStateStatus } from "react-native";

export function shouldPauseMediaDownloads(
  appState: AppStateStatus,
  policy: { paused: boolean; cellular: boolean },
  network: NetworkState,
): boolean {
  // "Wait for Wi-Fi" holds downloads on mobile data only. A VPN reports its
  // tunnel instead of the link under it (UNKNOWN on iOS, VPN on Android) and a
  // cable reports ETHERNET, so requiring WIFI would never download on those.
  return appState !== "active" || policy.paused ||
    network.isConnected === false || network.isInternetReachable === false ||
    (!policy.cellular && network.type === "CELLULAR");
}
