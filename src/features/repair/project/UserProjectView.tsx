"use client";

import type { ProjectBrief } from "@/schemas/project-brief.schema";
import Link from "next/link";
import {
  BadgeCheck,
  BookmarkCheck,
  CheckCircle2,
  CircleAlert,
  Clock3,
  FileText,
  Image as ImageIcon,
  Lightbulb,
  MapPin,
  Sparkles,
  Table2,
  WalletCards,
  Wrench,
} from "lucide-react";
import { EvidencePhoto } from "./EvidencePhoto";
import { PriceSources } from "./PriceSources";
import { analysisSourceLabel, priceDisplay } from "./report-presentation";

type RequestBriefProps = { project: ProjectBrief; description?: string; category?: string; propertyName?: string };

function humanise(value?: string) {
  return value?.replaceAll("_", " ") || "General repair";
}

export function UserProjectView({ project, description, category, propertyName }: RequestBriefProps) {
  const pricing = project.pricing;
  const price = priceDisplay(pricing, project.source);
  const photos = project.evidence.photos;
  const observations = [
    project.problem.observed_problem,
    project.problem.duration ? `Present for ${project.problem.duration}` : undefined,
    project.problem.condition,
  ].filter(Boolean);
  return (
    <article className="request-brief">
      <section className="brief-hero">
        <div className="brief-overview">
          <div className="brief-ready"><BadgeCheck size={16} /> Brief ready</div>
          <h1>{humanise(project.problem.affected_item)}</h1>
          <p className="brief-location"><MapPin size={13} />{propertyName || "Home unavailable"} · {project.problem.property} · {project.problem.location}</p>
        </div>
      </section>

      <section className="brief-summary" aria-label="Estimate summary">
        <div><WalletCards size={17} /><span><small>{price.label}</small><strong>{price.range}</strong></span></div>
        <div><Clock3 size={17} /><span><small>Estimated duration</small><strong>{project.repair.estimated_duration}</strong></span></div>
      </section>

      <section className="brief-section input-section">
        <div className="brief-heading"><h2>Your input</h2></div>
        <div className="input-content">
          <div className="input-details">
            <div className="input-copy"><ImageIcon size={14} /><div><small>Description</small><p>{description || project.problem.observed_problem}</p></div></div>
            <div className="issue-type"><small><CircleAlert size={12} /> Issue type</small><span>{category || humanise(project.problem.affected_item)}</span></div>
          </div>
        </div>
        {photos.length > 0 && <div className="evidence-gallery" aria-label="Submitted photos">
          {photos.map((photo, index) => <EvidencePhoto key={photo.id} requestId={project.request_id} photo={photo} className="evidence-thumbnail" alt={`Repair photo ${index + 1}`} openable />)}
        </div>}
      </section>

      <section className="brief-section assessment-section">
        <div className="brief-heading icon-heading"><Sparkles size={17} /><h2>{analysisSourceLabel(project.source, project.assessment_method)}</h2></div>
        <div className="assessment-field"><small>Likely issue</small><strong>{project.repair.likely_issue}</strong></div>
        <div className="assessment-field"><small>Observed</small><div className="observations">{observations.map((observation) => <span key={observation}><CheckCircle2 size={13} />{observation}</span>)}</div></div>
        <div className="assessment-field urgency"><small>Urgency</small><strong><i className={project.repair.urgency.toLowerCase()} />{project.repair.urgency}</strong></div>
      </section>

      <section className="brief-section work-section">
        <div className="brief-heading icon-heading"><Wrench size={17} /><h2>Recommended work</h2></div>
        <div className="work-content">
          <p className="report-work">{project.repair.recommended_work}</p>
          {pricing.trade && <div className="trade"><small>Trade</small><span>{pricing.trade}</span></div>}
        </div>
      </section>

      <section className="brief-section estimate-section">
        <div className="brief-heading icon-heading"><Table2 size={17} /><h2>Estimate</h2></div>
        <div className="estimate-grid">
          <div><small>{price.label}</small><strong>{price.range}</strong></div>
          <div><small>Estimated duration</small><strong>{project.repair.estimated_duration}</strong></div>
          <div><small>Assessment confidence</small><strong>{project.repair.confidence}</strong></div>
          <div><small>Site visit</small><strong>{project.repair.site_visit_required ? "Recommended" : "Not required"}</strong></div>
          {pricing.pricing_unit && <div><small>Pricing unit</small><strong>{pricing.pricing_unit}</strong></div>}
          {pricing.catalog_version && <div><small>Pricing catalog</small><strong>{pricing.catalog_version}</strong></div>}
          {pricing.subtype && <div><small>Catalog job</small><strong>{pricing.subtype}</strong></div>}
          {pricing.work_goal && <div><small>Work goal</small><strong>{pricing.work_goal}</strong></div>}
        </div>
        {price.reason && <p className="estimate-note"><Lightbulb size={15} /> {price.reason}</p>}
        {!price.reason && <p className="estimate-note"><Lightbulb size={15} /> {project.source === "demo" ? "Illustrative pricing for the demo." : "Final scope and price may vary after on-site inspection."}</p>}
        {pricing.scope && !price.reason && <p className="estimate-note">{pricing.scope}</p>}
        {!price.reason && <PriceSources pricing={pricing} />}
      </section>

      <div className="brief-actions no-print">
        <Link className="save-request" href="/requests"><BookmarkCheck size={17} /> View saved requests</Link>
        <button className="export-brief" type="button" onClick={() => window.print()}><FileText size={17} /> Export PDF</button>
        <Link className="contractor-view-link" href={`/requests/${project.request_id}/contractor`}><Wrench size={17} /> Contractor format</Link>
      </div>
    </article>
  );
}
