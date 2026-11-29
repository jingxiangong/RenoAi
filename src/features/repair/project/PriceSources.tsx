import type { PriceResult } from "@/schemas/price-result.schema";

export function PriceSources({ pricing }: { pricing: PriceResult }) {
  if (pricing.source_status !== "verified") return null;
  const links = pricing.source_urls?.filter((url) => /^https?:\/\//i.test(url)) ?? [];

  return (
    <div className="pricing-sources">
      <p>Verified pricing sources{pricing.source_checked_on && ` · Checked ${pricing.source_checked_on}`}</p>
      {links.length > 0 && <ul>
        {links.map((url) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></li>)}
      </ul>}
    </div>
  );
}
