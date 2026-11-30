"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useLocalStore, useSyncState } from "@/features/account-data/context";
import { newId } from "@/lib/utils";
import type { Property } from "@/schemas/property.schema";

const homeTypes: Array<{
  label: Property["home_type"];
  icon: string;
  width: number;
  height: number;
}> = [
  { label: "HDB", icon: "/onboarding/hdb.svg", width: 32, height: 31 },
  { label: "Condo", icon: "/onboarding/condo.svg", width: 33, height: 32 },
  { label: "Landed", icon: "/onboarding/landed.svg", width: 34, height: 28 },
  { label: "Other", icon: "/onboarding/other.svg", width: 37, height: 29 },
];

function Stepper({ step }: { step: 1 | 2 }) {
  return (
    <div className="onboarding-stepper" aria-label={`Step ${step} of 2`}>
      {step === 2 ? (
        <Image className="onboarding-step-complete" src="/onboarding/step-complete.svg" alt="" width={28} height={28} />
      ) : (
        <span className="active">1</span>
      )}
      <i />
      <span className={step >= 2 ? "active" : ""}>2</span>
    </div>
  );
}

export function OnboardingForm({ isAddingProperty = false }: { isAddingProperty?: boolean }) {
  const localStore = useLocalStore();
  const syncState = useSyncState();
  const router = useRouter();
  const heading = useRef<HTMLHeadingElement>(null);
  const areaInput = useRef<HTMLInputElement>(null);
  const savedHome = useRef(false);
  const [error, setError] = useState("");
  const [step, setStep] = useState<1 | 2>(1);
  const [homeType, setHomeType] = useState<Property["home_type"]>("HDB");
  const [area, setArea] = useState("");
  const homesAvailable = syncState.mode === "cloud" || syncState.mode === "local";
  const hasExistingHome = homesAvailable && localStore.properties().length > 0;
  const continueToHome = !isAddingProperty && hasExistingHome;

  useEffect(() => {
    if (continueToHome) router.replace("/home");
  }, [continueToHome, router]);

  function changeStep(next: 1 | 2) {
    setError("");
    setStep(next);
    window.requestAnimationFrame(() => heading.current?.focus());
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savedHome.current) return;
    const neighborhood = area.trim();
    if (!neighborhood) {
      setError("Enter your neighborhood or town.");
      areaInput.current?.focus();
      return;
    }
    const propertyCount = localStore.properties().length;
    if (!isAddingProperty && propertyCount > 0) {
      router.replace("/home");
      return;
    }
    const saved = localStore.saveProperty({
      id: newId("property"),
      user_id: "user_local",
      name: propertyCount ? `My Home ${propertyCount + 1}` : "My Home",
      home_type: homeType,
      address: { postal_code: "", address_line: neighborhood },
      created_at: new Date().toISOString(),
    });
    if (saved) {
      savedHome.current = true;
      router.replace("/home");
    } else setError("This home could not be saved. Try again.");
  }

  if (!homesAvailable || continueToHome) {
    return (
      <main className="onboarding-page">
        <p role="status">{continueToHome ? "Opening your homes…" : syncState.loading ? "Loading your homes…" : "Your homes are currently unavailable."}</p>
      </main>
    );
  }

  if (step === 2) {
    return (
      <main className="onboarding-page">
        <form className="onboarding-details" onSubmit={submit}>
          <div className="onboarding-navigation">
            <button
              className="onboarding-back"
              type="button"
              aria-label="Back to home type"
              onClick={() => changeStep(1)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <Stepper step={2} />
          </div>
          <div className="onboarding-area">
            <div className="onboarding-area-content">
              <h1 ref={heading} tabIndex={-1}>Which area is<br />your home in?</h1>
              <div className="onboarding-area-field">
                <label>
                  <Image src="/onboarding/location.svg" alt="" width={18} height={20} />
                  <input
                    ref={areaInput}
                    aria-label="Home area"
                    aria-describedby={error ? "home-area-hint home-area-error" : "home-area-hint"}
                    aria-invalid={error && !area.trim() ? true : undefined}
                    placeholder="Enter your area, e.g. Tampines"
                    maxLength={300}
                    value={area}
                    onChange={(event) => { setArea(event.target.value); setError(""); }}
                    required
                  />
                </label>
                <p id="home-area-hint">Enter your Singapore neighborhood or town only.</p>
                {error && <p id="home-area-error" role="alert">{error}</p>}
              </div>
            </div>
            <button className="onboarding-continue" type="submit">Get Started</button>
          </div>
        </form>
      </main>
    );
  }

  return (
    <main className="onboarding-page">
      <div className="onboarding-flow">
        <div className="onboarding-navigation">
          {isAddingProperty && <Link className="onboarding-back" href="/home" aria-label="Cancel adding home">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          </Link>}
          <Stepper step={1} />
        </div>

        <section className="onboarding-question">
          <div className="onboarding-intro">
            <h1 ref={heading} tabIndex={-1}>What type of home is this?</h1>
            <p>This helps us tailor the best<br />solutions for you.</p>
          </div>

          <div className="home-type-list" role="radiogroup" aria-label="Home type">
            {homeTypes.map((item) => {
              const selected = item.label === homeType;
              return (
                <label className={`home-type-option${selected ? " selected" : ""}`} key={item.label}>
                  <input className="home-type-input" type="radio" name="home-type" value={item.label} checked={selected} onChange={() => setHomeType(item.label)} />
                  <span className="home-type-copy">
                    <span className="home-type-icon">
                      <Image src={item.icon} alt="" width={item.width} height={item.height} />
                    </span>
                    <span>{item.label}</span>
                  </span>
                  <span className={`home-type-radio${selected ? " selected" : ""}`} aria-hidden>
                    {selected && <Image src="/onboarding/check.svg" alt="" width={12} height={9} />}
                  </span>
                </label>
              );
            })}
          </div>

          <button className="onboarding-continue" type="button" onClick={() => changeStep(2)}>Continue</button>
        </section>
      </div>
    </main>
  );
}
