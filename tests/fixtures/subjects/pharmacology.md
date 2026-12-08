# Pharmacokinetics and Pharmacodynamics

## Pharmacokinetics (what the body does to the drug): ADME

- **Absorption:** movement from the site of administration into the blood.
- **Distribution:** delivery from blood to tissues. Depends on blood flow, lipid solubility, plasma protein binding (only unbound drug is active and can diffuse) and tissue barriers such as the blood-brain barrier.
- **Metabolism:** mainly hepatic. Phase I reactions (oxidation, reduction, hydrolysis) are mostly done by cytochrome P450 (CYP450) enzymes. Phase II reactions are conjugation (glucuronidation, sulfation, acetylation) and usually make drugs more water soluble and inactive.
- **Excretion:** mainly renal (glomerular filtration plus active tubular secretion), also biliary and pulmonary.

## Bioavailability and first-pass metabolism

- **Bioavailability (F)** is the fraction of the administered dose that reaches the systemic circulation unchanged. By definition IV dosing gives $F = 1$ (100%).
- $F = \dfrac{AUC_{oral}}{AUC_{IV}}$ for the same dose, where AUC is the area under the plasma concentration-time curve.
- **First-pass metabolism:** an orally absorbed drug travels via the portal vein to the liver, where part of it is metabolised before reaching the systemic circulation. High first-pass drugs include lidocaine, propranolol, morphine and glyceryl trinitrate (GTN).

## Volume of distribution

$$V_d = \frac{\text{amount of drug in body}}{C_p}$$

- $V_d$ is an apparent volume, not a real one. Reference volumes in a 70 kg adult: plasma about 3 L, extracellular fluid about 14 L, total body water about 42 L.
- Small $V_d$ (about 3 to 10 L): drug stays in plasma, often large or highly protein bound (heparin, warfarin).
- Very large $V_d$ (hundreds of litres): extensive tissue binding (digoxin, chloroquine, amiodarone).

## Clearance and half-life

- **Clearance (CL):** the volume of plasma completely cleared of drug per unit time. $CL = \dfrac{\text{rate of elimination}}{C_p}$.
- Elimination rate constant: $k_e = \dfrac{CL}{V_d}$.
- Half-life, the time for plasma concentration to fall by half:

$$t_{1/2} = \frac{0.693 \times V_d}{CL}$$

- A larger $V_d$ lengthens $t_{1/2}$; a larger CL shortens it. Half-life is therefore a dependent variable, and $V_d$ and CL are the independent ones.

## Steady state and loading dose

- With repeated dosing, steady state is reached when the rate of drug input equals the rate of elimination.
- It takes about **4 to 5 half-lives** (about 94% after 4, 97% after 5), regardless of the dose size or interval.
- Average steady-state concentration: $C_{ss} = \dfrac{F \times \text{dose rate}}{CL}$. Doubling the dose rate doubles $C_{ss}$ but does not change the time to reach it.
- A **loading dose** gives the target concentration immediately: $\text{loading dose} = \dfrac{C_{target} \times V_d}{F}$. It is useful for drugs with a long half-life (digoxin, amiodarone) or when rapid effect is needed.
- The **maintenance dose rate** depends on clearance: $\text{dose rate} = \dfrac{CL \times C_{target}}{F}$.

## First-order vs zero-order kinetics

- **First-order:** a constant fraction of drug is eliminated per unit time. The rate is proportional to concentration, and the half-life is constant. Most drugs at therapeutic doses behave this way.
- **Zero-order (saturable):** a constant amount is eliminated per unit time because elimination enzymes are saturated. The half-life is not constant and gets longer as dose rises.
- **Ethanol** is eliminated at a roughly constant rate of about 7 to 10 g per hour (about one standard drink per hour).
- **Phenytoin** shows Michaelis-Menten kinetics: it changes from first-order to zero-order within its therapeutic range, so a small dose increase can cause a disproportionately large rise in plasma level and toxicity. High-dose aspirin is also saturable.

## Pharmacodynamics (what the drug does to the body)

- **Agonist:** binds a receptor and activates it. A *full agonist* produces the maximal response; a *partial agonist* (buprenorphine at the mu opioid receptor) produces a submaximal response even at full receptor occupancy.
- **Competitive antagonist:** reversibly binds the same site (naloxone at opioid receptors). It shifts the dose-response curve to the right (higher EC50) without changing $E_{max}$, and the effect can be overcome by more agonist.
- **Non-competitive or irreversible antagonist:** lowers $E_{max}$ and cannot be overcome by more agonist (phenoxybenzamine).
- **EC50:** the concentration giving 50% of the maximal effect.
- **Potency:** the amount of drug needed for a given effect. A lower EC50 means higher potency.
- **Efficacy:** the maximal effect a drug can produce ($E_{max}$).

## Therapeutic index

$$TI = \frac{TD_{50}}{ED_{50}}$$

- $TD_{50}$ is the dose toxic to 50% of subjects and $ED_{50}$ is the dose effective in 50%. In animal studies $LD_{50}$ replaces $TD_{50}$.
- A large TI means a wide safety margin. **Narrow therapeutic index** drugs need monitoring: warfarin, digoxin, lithium, phenytoin, theophylline, gentamicin.

## CYP450 interactions

- CYP3A4 metabolises about half of all drugs; CYP2D6 converts codeine to morphine; CYP2C9 metabolises warfarin; CYP2C19 activates clopidogrel.
- **Inducers** increase enzyme synthesis, lowering levels of substrates: rifampicin, phenytoin, carbamazepine, phenobarbital, St John's wort, chronic alcohol use, griseofulvin. Induction is slow (days to weeks). Rifampicin can cause failure of the combined oral contraceptive and reduce the effect of warfarin.
- **Inhibitors** block the enzyme, raising levels of substrates: erythromycin, clarithromycin, ketoconazole, ritonavir, cimetidine, fluoxetine, grapefruit juice (intestinal CYP3A4), acute alcohol use. Inhibition is rapid (hours to days).
