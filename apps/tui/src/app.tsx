import { fetchSiteStatus, type SiteStatus } from "@heartican/client";
import { Box, Text, useApp, useInput, useStdin } from "ink";
import { useEffect, useState } from "react";

const RETRY_MS = 2000;

type State =
  | { kind: "loading" }
  | { kind: "online"; status: SiteStatus }
  | { kind: "offline"; message: string };

export function App({ siteUrl }: { siteUrl: string }) {
  const { exit } = useApp();
  const { isRawModeSupported } = useStdin();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt re-runs the fetch
  useEffect(() => {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;

    fetchSiteStatus(siteUrl, controller.signal).then(
      (status) => {
        if (!controller.signal.aborted) setState({ kind: "online", status });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        setState({ kind: "offline", message });
        retry = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      },
    );

    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [siteUrl, attempt]);

  useInput(
    (input) => {
      if (input === "q") exit();
      if (input === "r") {
        setState({ kind: "loading" });
        setAttempt((n) => n + 1);
      }
    },
    { isActive: isRawModeSupported },
  );

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      paddingX={1}
      alignSelf="flex-start"
    >
      <Text bold>heartican</Text>
      <Text dimColor>{siteUrl}</Text>
      <Box marginY={1} flexDirection="column">
        <StatusView state={state} />
      </Box>
      <Text dimColor>r refresh · q quit</Text>
    </Box>
  );
}

function StatusView({ state }: { state: State }) {
  if (state.kind === "loading") {
    return <Text color="yellow">Loading…</Text>;
  }
  if (state.kind === "offline") {
    return (
      <>
        <Text color="red">Offline, retrying</Text>
        <Text>{state.message}</Text>
      </>
    );
  }
  const { version, commit, builtAt } = state.status;
  return (
    <>
      <Text color="green">Online</Text>
      <Text>Version {version}</Text>
      <Text>Commit {commit}</Text>
      <Text>Built {builtAt}</Text>
    </>
  );
}
