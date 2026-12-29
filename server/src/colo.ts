// Cloudflare veri merkezi kodu (IATA) → şehir ve ülke. Ülke, çıkış IP'sinin kayıtlı olduğu ülkeden (trace "loc")
// değil veri merkezinden belirlenir: Amsterdam'daki bir veri merkezinin IP'si ABD'ye kayıtlı olabilir.
export const COLOS: Record<string, { city: string; cc: string }> = {
  FRA: { city: "Frankfurt", cc: "DE" }, DUS: { city: "Düsseldorf", cc: "DE" }, MUC: { city: "München", cc: "DE" },
  HAM: { city: "Hamburg", cc: "DE" }, TXL: { city: "Berlin", cc: "DE" }, BER: { city: "Berlin", cc: "DE" },
  AMS: { city: "Amsterdam", cc: "NL" }, LHR: { city: "London", cc: "GB" }, MAN: { city: "Manchester", cc: "GB" },
  CDG: { city: "Paris", cc: "FR" }, MRS: { city: "Marseille", cc: "FR" }, MAD: { city: "Madrid", cc: "ES" },
  BCN: { city: "Barcelona", cc: "ES" }, MXP: { city: "Milano", cc: "IT" }, FCO: { city: "Roma", cc: "IT" },
  VIE: { city: "Wien", cc: "AT" }, ZRH: { city: "Zürich", cc: "CH" }, GVA: { city: "Genève", cc: "CH" },
  BRU: { city: "Bruxelles", cc: "BE" }, DUB: { city: "Dublin", cc: "IE" }, CPH: { city: "København", cc: "DK" },
  ARN: { city: "Stockholm", cc: "SE" }, OSL: { city: "Oslo", cc: "NO" }, HEL: { city: "Helsinki", cc: "FI" },
  WAW: { city: "Warszawa", cc: "PL" }, PRG: { city: "Praha", cc: "CZ" }, BUD: { city: "Budapest", cc: "HU" },
  OTP: { city: "București", cc: "RO" }, SOF: { city: "Sofia", cc: "BG" }, ATH: { city: "Athína", cc: "GR" },
  LIS: { city: "Lisboa", cc: "PT" }, KBP: { city: "Kyiv", cc: "UA" }, IST: { city: "İstanbul", cc: "TR" },
  ESB: { city: "Ankara", cc: "TR" }, ADB: { city: "İzmir", cc: "TR" }, TLV: { city: "Tel Aviv", cc: "IL" },
  DXB: { city: "Dubai", cc: "AE" }, BAH: { city: "Manama", cc: "BH" }, DOH: { city: "Doha", cc: "QA" },
  IAD: { city: "Ashburn", cc: "US" }, EWR: { city: "Newark", cc: "US" }, ORD: { city: "Chicago", cc: "US" },
  DFW: { city: "Dallas", cc: "US" }, ATL: { city: "Atlanta", cc: "US" }, MIA: { city: "Miami", cc: "US" },
  SJC: { city: "San Jose", cc: "US" }, LAX: { city: "Los Angeles", cc: "US" }, SEA: { city: "Seattle", cc: "US" },
  DEN: { city: "Denver", cc: "US" }, BOS: { city: "Boston", cc: "US" }, YYZ: { city: "Toronto", cc: "CA" },
  YUL: { city: "Montréal", cc: "CA" }, GRU: { city: "São Paulo", cc: "BR" }, SIN: { city: "Singapore", cc: "SG" },
  HKG: { city: "Hong Kong", cc: "HK" }, NRT: { city: "Tokyo", cc: "JP" }, KIX: { city: "Osaka", cc: "JP" },
  ICN: { city: "Seoul", cc: "KR" }, SYD: { city: "Sydney", cc: "AU" }, BOM: { city: "Mumbai", cc: "IN" },
  DEL: { city: "New Delhi", cc: "IN" }, JNB: { city: "Johannesburg", cc: "ZA" }, CAI: { city: "Cairo", cc: "EG" },
};

export function coloInfo(colo: string | null | undefined, loc?: string | null): { city: string | null; cc: string | null } {
  const c = colo ? COLOS[colo] : undefined;
  return { city: c?.city ?? null, cc: c?.cc ?? (colo ? null : loc ?? null) };
}
