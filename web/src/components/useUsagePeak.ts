import { useEffect, useState } from "react";
import { watchProviderData } from "../lib/providerData";
import { parseProviderUsage, peakUsage } from "../lib/usageApi";

/** The most-used limit across providers, for the Settings row. */
export function useUsagePeak() {
  const [peak, setPeak] = useState<number | null>(null);
  useEffect(() => watchProviderData((value) => { try { setPeak(peakUsage(parseProviderUsage(value))); } catch { setPeak(null); } }, () => setPeak(null)), []);
  return peak;
}
