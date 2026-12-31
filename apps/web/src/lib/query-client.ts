import { QueryClient } from "@tanstack/react-query";

export const createQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false },
      // Otherwise disconnecting while offline waits for the network to return.
      mutations: { networkMode: "always" },
    },
  });

/** Shared by the header and the portfolio, so both read the same prices. */
export const queryClient = createQueryClient();
