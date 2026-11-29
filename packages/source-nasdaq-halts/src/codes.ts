/**
 * The reason codes of the trade halts of Nasdaq Trader, from the page of the halt codes. A halt code tells why trading
 * stops. A resumption code tells that the quotes or the trades start again. When a security resumes quoting, the feed
 * changes the code of its item.
 */

/** The class of a code. The class gives the kind of the report. */
export type CodeClass = "marketwide" | "suspension" | "security";

/** The facts of one known code. */
export interface CodeFacts {
  /** The words of the page of the halt codes. */
  readonly meaning: string;
  readonly class: CodeClass;
  /** True: the code tells of a resumption, not of a halt. */
  readonly resumption: boolean;
  /** The level of a market-wide circuit breaker, from 1 to 3. The code `MWC0` carries a halt over from the day before. */
  readonly level?: 0 | 1 | 2 | 3;
}

/** The page of the halt codes of Nasdaq Trader. */
export const CODES_PAGE = "https://www.nasdaqtrader.com/Trader.aspx?id=TradeHaltCodes";

const halt = (meaning: string, codeClass: CodeClass = "security"): CodeFacts => ({ meaning, class: codeClass, resumption: false });
const resumes = (meaning: string, codeClass: CodeClass = "security"): CodeFacts => ({ meaning, class: codeClass, resumption: true });
const breaker = (level: 0 | 1 | 2 | 3, meaning: string): CodeFacts => ({ meaning, class: "marketwide", resumption: false, level });

/** A known code. */
export type KnownCode =
  | "T1" | "T2" | "T5" | "T6" | "T8" | "T12" | "H4" | "H9" | "H10" | "H11" | "O1" | "IPO1" | "M1" | "M2" | "LUDP" | "LUDS" | "M"
  | "MWC1" | "MWC2" | "MWC3" | "MWC0" | "MWCQ" | "T3" | "T7" | "R4" | "R9" | "C3" | "C4" | "C9" | "C11" | "R1" | "R2" | "IPOQ" | "IPOE" | "D";

/** Each known code with its facts. The words come from the page `CODES_PAGE`. */
export const KNOWN_CODES: Readonly<Record<KnownCode, CodeFacts>> = {
  T1: halt("Halt - News Pending"),
  T2: halt("Halt - News Released"),
  T5: halt("Single Stock Trading Pause in Effect"),
  T6: halt("Halt - Extraordinary Market Activity"),
  T8: halt("Halt - Exchange-Traded-Fund (ETF)"),
  T12: halt("Halt - Additional Information Requested by NASDAQ"),
  H4: halt("Halt - Non-compliance"),
  H9: halt("Halt - Not Current"),
  H10: halt("Halt - SEC Trading Suspension", "suspension"),
  H11: halt("Halt - Regulatory Concern", "suspension"),
  O1: halt("Operations Halt, Contact Market Operations"),
  IPO1: halt("IPO Issue not yet Trading"),
  M1: halt("Corporate Action"),
  M2: halt("Quotation Not Available"),
  LUDP: halt("Volatility Trading Pause"),
  LUDS: halt("Volatility Trading Pause - Straddle Condition"),
  M: halt("Volatility Trading Pause"),
  MWC1: breaker(1, "Market Wide Circuit Breaker Halt - Level 1"),
  MWC2: breaker(2, "Market Wide Circuit Breaker Halt - Level 2"),
  MWC3: breaker(3, "Market Wide Circuit Breaker Halt - Level 3"),
  MWC0: breaker(0, "Market Wide Circuit Breaker Halt - Carry over from previous day"),
  MWCQ: resumes("Market Wide Circuit Breaker Resumption", "marketwide"),
  T3: resumes("News and Resumption Times"),
  T7: resumes("Single Stock Trading Pause/Quotation-Only Period"),
  R4: resumes("Qualifications Issues Reviewed/Resolved, Quotations/Trading to Resume"),
  R9: resumes("Filing Requirements Satisfied/Resolved, Quotations/Trading To Resume"),
  C3: resumes("Issuer News Not Forthcoming, Quotations/Trading To Resume"),
  C4: resumes("Qualifications Halt ended, maint. req. met, Resume"),
  C9: resumes("Qualifications Halt Concluded, Filings Met, Quotes/Trades To Resume"),
  C11: resumes("Trade Halt Concluded By Other Regulatory Auth, Quotes/Trades Resume"),
  R1: resumes("New Issue Available"),
  R2: resumes("Issue Available"),
  IPOQ: resumes("IPO security released for quotation"),
  IPOE: resumes("IPO security - positioning window extension"),
  D: halt("Security deletion from NASDAQ / CQS"),
};

/**
 * The reason code of one halt. A known code has its facts. An unknown code is `other`, with its text: the reader keeps
 * it and does not throw. An empty code is `none`: the page of the codes gives a space for "Reason Not Available".
 */
export type ReasonCode =
  | { readonly kind: "known"; readonly code: KnownCode; readonly facts: CodeFacts }
  | { readonly kind: "other"; readonly raw: string }
  | { readonly kind: "none" };

/** This function tells if a text is a known code. */
export function isKnownCode(text: string): text is KnownCode {
  return Object.hasOwn(KNOWN_CODES, text);
}

/** This function reads a reason code. It does not throw. A text with spaces at its ends gives the code with no spaces. */
export function readReasonCode(text: string | undefined): ReasonCode {
  const raw = (text ?? "").trim();
  if (raw === "") return { kind: "none" };
  const upper = raw.toUpperCase();
  return isKnownCode(upper) ? { kind: "known", code: upper, facts: KNOWN_CODES[upper] } : { kind: "other", raw };
}

/** This function gives the class of a reason code. An unknown code and an empty code are of the class `security`. */
export function classOf(code: ReasonCode): CodeClass {
  return code.kind === "known" ? code.facts.class : "security";
}

/** This function gives the text of a reason code: the code, the raw text, or an empty text. */
export function codeText(code: ReasonCode): string {
  return code.kind === "known" ? code.code : code.kind === "other" ? code.raw : "";
}
