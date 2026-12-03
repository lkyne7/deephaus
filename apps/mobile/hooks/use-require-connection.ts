import { useCallback } from "react";
import { Alert } from "react-native";
import { useOnline } from "@/lib/use-online";

/**
 * Guard for a change only the server can make (exams, renaming or deleting a
 * deck). Offline it says so before anything is attempted and returns false,
 * rather than letting the request fail with a network error.
 *
 *   const requireConnection = useRequireConnection("Changing an exam needs a connection.");
 *   if (!requireConnection()) return;
 */
export function useRequireConnection(message: string): () => boolean {
  const online = useOnline();
  return useCallback(() => {
    if (online) return true;
    Alert.alert("You're offline", message);
    return false;
  }, [online, message]);
}
