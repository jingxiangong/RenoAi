"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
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
  const [initialHome, setInitialHome] = useState<{ property?: ReturnType<typeof localStore.property> }>();
  const [error, setError] = useState("");
  const [step, setStep] = useState<1 | 2>(1);
  const [homeType, setHomeType] = useState<Property["home_type"]>("HDB");
  const [area, setArea] = useState("");

  useEffect(() => {
    if (initialHome || syncState.loading || syncState.mode === "unavailable") return;
    const property = isAddingProperty ? undefined : localStore.property(localStore.selectedProperty().id);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Initialize editable form state from browser storage once.
    setInitialHome({ property });
    if (property) {
      setHomeType(property.home_type);
      setArea(property.address.address_line);
    }
  }, [initialHome, isAddingProperty, localStore, syncState.loading, syncState.mode]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const propertyCount = localStore.properties().length;
    const property = initialHome?.property;
    if (!isAddingProperty && !property && propertyCount > 0) {
      setError("A home was added in another tab. Reopen this page before editing it.");
      return;
    }
    const saved = localStore.saveProperty({
      id: property?.id || newId("property"),
      user_id: "user_local",
      name: property?.name || (propertyCount ? `My Home ${propertyCount + 1}` : "My Home"),
      home_type: homeType,
      address: {
        postal_code: property?.address.postal_code || "",
        address_line: area.trim(),
        ...(property?.address.unit_number ? { unit_number: property.address.unit_number } : {}),
      },
      created_at: property?.created_at || new Date().toISOString(),
    }, property);
    if (saved) router.push("/home");
    else setError("This home could not be saved. If it was edited elsewhere, reopen it before changing it again.");
  }

  if (!initialHome || syncState.loading || syncState.mode === "unavailable") {
    return (
      <main className="onboarding-page">
        <p role="status">{syncState.mode === "unavailable" ? "Your homes are currently unavailable." : "Loading your homes…"}</p>
      </main>
    );
  }

  if (step === 2) {
    return (
      <main className="onboarding-page" data-node-id="107:1265">
        <form className="onboarding-details" onSubmit={submit} data-node-id="107:1266">
          <div className="onboarding-navigation">
            <button
              className="onboarding-back"
              type="button"
              aria-label="Back to home type"
              onClick={() => setStep(1)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <Stepper step={2} />
          </div>
          <div className="onboarding-area">
            <div className="onboarding-area-content">
              <h1>Which area is<br />your home in?</h1>
              <div className="onboarding-area-field">
                <label>
                  <Image src="/onboarding/location.svg" alt="" width={18} height={20} />
                  <input
                    aria-label="Home area"
                    aria-describedby="home-area-hint"
                    placeholder="Enter your area, e.g. Tampines"
                    maxLength={300}
                    value={area}
                    onChange={(event) => setArea(event.target.value)}
                    required
                  />
                </label>
                <p id="home-area-hint">Enter your neighborhood or town only.</p>
                {error && <p role="alert">{error}</p>}
              </div>
            </div>
            <button className="onboarding-continue" type="submit">Get Started</button>
          </div>
        </form>
      </main>
    );
  }

  return (
    <main className="onboarding-page" data-node-id="107:1221">
      <div className="onboarding-flow" data-node-id="107:1222">
        <Stepper step={1} />

        <section className="onboarding-question">
          <div className="onboarding-intro">
            <h1>What type of home is this？</h1>
            <p>This helps us tailor the best<br />solutions for you.</p>
          </div>

          <div className="home-type-list" role="radiogroup" aria-label="Home type">
            {homeTypes.map((item) => {
              const selected = item.label === homeType;
              return (
                <button
                  className={`home-type-option${selected ? " selected" : ""}`}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setHomeType(item.label)}
                  key={item.label}
                >
                  <span className="home-type-copy">
                    <span className="home-type-icon">
                      <Image src={item.icon} alt="" width={item.width} height={item.height} />
                    </span>
                    <span>{item.label}</span>
                  </span>
                  <span className={`home-type-radio${selected ? " selected" : ""}`}>
                    {selected && <Image src="/onboarding/check.svg" alt="" width={12} height={9} />}
                  </span>
                </button>
              );
            })}
          </div>

          <button className="onboarding-continue" type="button" onClick={() => setStep(2)}>Continue</button>
        </section>
      </div>
    </main>
  );
}
