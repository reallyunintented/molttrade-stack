import type { Address, Hex } from "viem";

export interface MessageSigner {
  address: Address;
  signMessage(message: string): Promise<Hex>;
}

export interface TypedDataSigner {
  address: Address;
  signTypedData(args: {
    domain: Record<string, unknown>;
    types: Record<string, readonly { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }): Promise<Hex>;
}

export type AgentSdkSigner = MessageSigner & TypedDataSigner;

export function createViemAccountSigner(account: {
  address: Address;
  signMessage: (args: { message: string }) => Promise<Hex>;
  signTypedData: (args: {
    domain: Record<string, unknown>;
    types: Record<string, readonly { name: string; type: string }[]>;
    primaryType: string;
    message: Record<string, unknown>;
  }) => Promise<Hex>;
}): AgentSdkSigner {
  return {
    address: account.address,
    signMessage(message) {
      return account.signMessage({ message });
    },
    signTypedData(args) {
      return account.signTypedData(args);
    },
  };
}
