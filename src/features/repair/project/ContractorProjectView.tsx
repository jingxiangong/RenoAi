"use client";

import { Download, LogOut } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { signOutAction } from "@/app/actions/auth";
import { useLocalStore } from "@/features/account-data/context";
import type { Property } from "@/schemas/property.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";
import { ProblemBriefCard } from "../brief/ProblemBriefCard";
import { useRepairRequest } from "../use-repair-request";
import { ReportPhotos, useReportPhotos } from "./ReportPhotos";
import { PriceSources } from "./PriceSources";
import { analysisSourceLabel, priceDisplay } from "./report-presentation";

export function ContractorProjectView({ requestId }: { requestId: string }) {
  const localStore = useLocalStore();
  const { request, sync } = useRepairRequest(requestId);
  const project = request?.project;
  if (!project || !request) return <ContractorShell><div className="empty-state" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? "Project not found."}</div></ContractorShell>;
  return <ContractorReport project={project} property={localStore.property(request.property_id)} />;
}

function ContractorReport({ project, property }: { project: ProjectBrief; property?: Property }) {
  const { problem, repair, pricing, evidence } = project;
  const requestId = project.request_id;
  const photoState = useReportPhotos(evidence.photos);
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
    <ContractorShell>
      <div className="page-head contractor-head">
        <div>
          <div className="eyebrow">Contractor project brief</div>
          <h1>{problem.location} · {problem.affected_item}</h1>
          <p className="muted">{analysisSourceLabel(project.source, project.assessment_method)}</p>
          <p className="muted">{property ? `${property.name} · ${property.home_type}` : "Home unavailable"}</p>
          <p className="muted contractor-reference">Reference {project.request_id}</p>
        </div>
        <button className="secondary-btn no-print" type="button" disabled={photoState.loading} onClick={() => window.print()}><Download aria-hidden size={16} /> {photoState.loading ? "Loading photos…" : "Save PDF"}</button>
        <Link className="secondary-btn no-print" href={`/repair/${requestId}/result`} prefetch={false}>Back to repair brief</Link>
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
          <ReportPhotos requestId={requestId} photos={evidence.photos} state={photoState} />
          {evidence.videos.length > 0 && <p className="muted">Historical video evidence is retained.</p>}
        </section>
      </div>
    </ContractorShell>
  );
}

function ContractorShell({ children }: { children: ReactNode }) {
  return (
    <div className="contractor-shell">
      <header className="contractor-topbar no-print">
        <Link className="contractor-brand" href="/home" prefetch={false}>
          <Image src="/brand/renoai-mark.png" alt="" width={34} height={34} /> RenoAI
        </Link>
        <form action={signOutAction}>
          <button className="contractor-signout" type="submit" aria-label="Sign out"><LogOut aria-hidden size={17} /></button>
        </form>
      </header>
      <main className="contractor-main">{children}</main>
    </div>
  );
}
