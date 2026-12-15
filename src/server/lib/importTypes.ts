export interface ParsedTransaction {
  date: string;
  amountMinor: number;
  description: string;
  fitid?: string;
  category?: string;
}
