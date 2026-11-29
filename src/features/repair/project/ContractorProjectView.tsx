"use client";

import { Download } from "lucide-react";
import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { useLocalStore } from "@/features/account-data/context";
import { ProblemBriefCard } from "../brief/ProblemBriefCard";
import { useRepairRequest } from "../use-repair-request";
import { EvidencePhoto } from "./EvidencePhoto";
import { PriceSources } from "./PriceSources";
import { analysisSourceLabel, priceDisplay } from "./report-presentation";

export function ContractorProjectView({ requestId }: { requestId: string }) {
  const localStore = useLocalStore();
  const [request, , sync] = useRepairRequest(requestId);
  const project = request?.project;
  if (!project || !request) return <AppShell><div className="empty" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? "Project not found."}</div></AppShell>;

  const { problem, repair, pricing, evidence } = project;
  const property = localStore.property(request.property_id);
  const price = priceDisplay(pricing, project.source);
  const details = [
    ["Estimated duration", repair.estimated_duration],
    ["Site visit required", repair.site_visit_required ? "Yes" : "No"],
    ["Assessment confidence", repair.confidence],
    [price.label, price.range],
    ["Trade", pricing.trade],
    ["Pricing unit", pricing.pricing_unit],
    ["Pricing catalog", pricing.catalog_version],
    ["Catalog job", pricing.subtype],
    ["Work goal", pricing.work_goal],
  ].filter(([, value]) => Boolean(value));

  return (
    <AppShell>
      <div className="page-head contractor-head">
        <div>
          <div className="eyebrow">Contractor project brief</div>
          <h1>{problem.location} · {problem.affected_item}</h1>
          <p className="muted">{analysisSourceLabel(project.source, project.assessment_method)}</p>
          <p className="muted">{property ? `${property.name} · ${property.home_type}` : "Home unavailable"}</p>
          <p className="muted contractor-reference">Reference {project.request_id}</p>
        </div>
        <button className="secondary-btn no-print" type="button" onClick={() => window.print()}><Download size={16} /> Save PDF</button>
        <Link className="secondary-btn no-print" href={`/repair/${requestId}/result`}>Back to repair brief</Link>
      </div>
      <div className="stack">
        <section>
          <div className="section-label">PROPERTY &amp; PROBLEM CONTEXT</div>
          <ProblemBriefCard brief={problem} />
        </section>
        <div className="two-col">
          <section className="card">
            <div className="section-label">LIKELY ISSUE</div>
            <h2>{repair.likely_issue}</h2>
            <p><span className="badge">{repair.urgency} urgency</span></p>
          </section>
          <section className="card">
            <div className="section-label">RECOMMENDED WORK</div>
            <p className="report-work">{repair.recommended_work}</p>
          </section>
        </div>
        <div className="detail-list">
          {details.map(([label, value]) => (
            <div className="detail" key={label}><small>{label}</small><strong>{value}</strong></div>
          ))}
        </div>
        {price.reason && <p>{price.reason}</p>}
        {!price.reason && <p>{project.source === "demo" ? "Illustrative pricing for the demo." : "Final scope and price may vary after on-site inspection."}</p>}
        {pricing.scope && !price.reason && <p>{pricing.scope}</p>}
        {!price.reason && <PriceSources pricing={pricing} />}
        <section className="card">
          <div className="section-label">EVIDENCE</div>
          <strong>{evidence.photos.length} photo(s) · {evidence.videos.length} video(s)</strong>
          {evidence.photos.length > 0 && <div className="evidence-gallery" aria-label="Submitted photos">
            {evidence.photos.map((photo, index) => <EvidencePhoto key={photo.id} requestId={requestId} photo={photo} className="evidence-thumbnail" alt={`Repair photo ${index + 1}`} openable />)}
          </div>}
          {evidence.videos.length > 0 && <p className="muted">Historical video evidence is retained.</p>}
        </section>
      </div>
    </AppShell>
  );
}
