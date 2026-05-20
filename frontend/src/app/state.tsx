import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { createMockAppApi, type AppApi, type AppSession } from "../api/client";
import { createLiveAppApi } from "../api/live";

const DEFAULT_DEMO_ADDRESS = "0x1111111111111111111111111111111111111111";

export interface WalletState {
  address: string | null;
  providerKind: "demo" | "injected" | null;
}

interface AppStateValue {
  api: AppApi;
  /** True when connected to a real network service; false in demo/mock mode. */
  isLive: boolean;
  wallet: WalletState;
  session: AppSession | null;
  walletError: string | null;
  connectWallet(): Promise<void>;
  disconnectWallet(): void;
}

const AppStateContext = createContext<AppStateValue | null>(null);

function readStoredSession(): AppSession | null {
  const raw = window.localStorage.getItem("molttrade.session");
  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as AppSession;
  } catch {
    return null;
  }
}

export function AppStateProvider({ children }: { children: ReactNode }) {
  const networkUrl = import.meta.env.VITE_NETWORK_URL as string | undefined;
  const demoAddress =
    (import.meta.env.VITE_DEMO_OWNER_ADDRESS as string | undefined) ?? DEFAULT_DEMO_ADDRESS;
  // Read once at mount; used to rehydrate both the api bearer token and session state.
  const storedSession = useRef(typeof window === "undefined" ? null : readStoredSession());

  const api = useMemo(
    () =>
      networkUrl
        ? createLiveAppApi(networkUrl, storedSession.current?.sessionToken)
        : createMockAppApi(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [wallet, setWallet] = useState<WalletState>({
    address: null,
    providerKind: null,
  });
  const [session, setSession] = useState<AppSession | null>(storedSession.current);
  const [walletError, setWalletError] = useState<string | null>(null);

  useEffect(() => {
    if (session) {
      window.localStorage.setItem("molttrade.session", JSON.stringify(session));
    } else {
      window.localStorage.removeItem("molttrade.session");
    }
  }, [session]);

  async function connectWallet() {
    setWalletError(null);
    try {
      const injected = (window as typeof window & { ethereum?: { request: (args: { method: string }) => Promise<string[]> } }).ethereum;

      if (injected) {
        const accounts = await injected.request({
          method: "eth_requestAccounts",
        });

        if (accounts.length > 0) {
          const ownerAddress = accounts[0];
          const nextSession = await api.signInOwnerWallet(ownerAddress, "injected");
          setWallet({
            address: ownerAddress,
            providerKind: "injected",
          });
          setSession(nextSession);
          return;
        }
      }

      if (!networkUrl) {
        const nextSession = await api.signInOwnerWallet(demoAddress, "demo");
        setWallet({
          address: demoAddress,
          providerKind: "demo",
        });
        setSession(nextSession);
        return;
      }

      throw new Error("No wallet available — install MetaMask or a compatible wallet.");
    } catch (error) {
      setWallet({
        address: null,
        providerKind: null,
      });
      setSession(null);
      setWalletError(error instanceof Error ? error.message : "Wallet connection failed");
    }
  }

  function disconnectWallet() {
    setWallet({
      address: null,
      providerKind: null,
    });
    setSession(null);
    setWalletError(null);
  }

  return (
    <AppStateContext.Provider
      value={{
        api,
        isLive: !!networkUrl,
        wallet,
        session,
        walletError,
        connectWallet,
        disconnectWallet,
      }}
    >
      {children}
    </AppStateContext.Provider>
  );
}

export function useAppState() {
  const value = useContext(AppStateContext);
  if (!value) {
    throw new Error("useAppState must be used inside AppStateProvider");
  }
  return value;
}
