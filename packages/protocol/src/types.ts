export type TransportChannel = 'sms' | 'ble' | 'lora' | 'qr' | 'api';

export interface CompressionStats {
  rawXdrBytes: number;
  rawBase64Chars: number;
  encodedBytes: number;
  compressed: boolean;
  savingsPercent: number;
  smsSegments: number;
  maxSegmentChars: number;
}

export interface SmsChunk {
  version: 'SM1';
  txId: string;
  index: number;
  total: number;
  compressed: boolean;
  crc: string;
  payload: string;
  raw: string;
}

export interface BinaryFrame {
  magic: number;
  version: number;
  flags: number;
  txIdBytes: Uint8Array;
  txId: string;
  index: number;
  total: number;
  payload: Uint8Array;
  crc: number;
}

export interface OfflinePaymentParams {
  senderSecret: string;
  recipientPublicKey: string;
  amountXlm: string;
  sequence: string;
  networkPassphrase: string;
  /** Optional issued Stellar asset code (e.g. USDC). Requires assetIssuer. */
  assetCode?: string;
  /** Optional issued Stellar asset issuer (G...). Requires assetCode. */
  assetIssuer?: string;
  /** Create and fund an unactivated Stellar destination account (native XLM only) */
  createAccount?: boolean;
  relayerPublicKey?: string;
  tipXlm?: string;
  memo?: string;
  /** Optional earliest valid unix timestamp (seconds) */
  minTime?: number;
  /** Validity window in seconds from now (default 86400 = 24 hours for offline relay) */
  timeoutSeconds?: number;
  /** Base fee in stroops for inner tx (default "100") */
  innerFeeStroops?: string;
}

export type OfflineBatchItem = Omit<
  OfflinePaymentParams,
  'senderSecret' | 'sequence' | 'networkPassphrase'
>;

export interface SignedOfflineTx {
  xdr: string;
  txHash: string;
  sequenceUsed: string;
  source: string;
  maxTime: number;
}

export interface InspectedOperation {
  type: string;
  destination?: string;
  amount?: string;
  asset?: string;
}

export interface DecodedTxInspection {
  validSignature: boolean;
  isExpired: boolean;
  isNotYetValid: boolean;
  source: string;
  sequence: string;
  innerFeeStroops: string;
  txHash: string;
  minTime: number | null;
  maxTime: number | null;
  memo: string | null;
  operations: InspectedOperation[];
  errors: string[];
}

export interface FeeBumpResult {
  feeBumpXdr: string;
  feeBumpHash: string;
  innerHash: string;
}

export interface RelayReceipt {
  ok: boolean;
  txHash?: string;
  ledger?: number;
  feeChargedStroops?: string;
  errorCode?: string;
}

export interface AccountSyncReply {
  exists: boolean;
  sequence: string;
  xlmBalance: string;
}
