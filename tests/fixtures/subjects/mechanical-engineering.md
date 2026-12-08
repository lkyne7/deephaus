# Mechanics of Materials

## Normal stress and strain

- **Normal stress** is internal force per unit area acting perpendicular to a cross-section:
$$\sigma = \frac{F}{A}$$
- The SI unit is the pascal: $1\ \text{Pa} = 1\ \text{N/m}^2$. In practice, $1\ \text{MPa} = 1\ \text{N/mm}^2$.
- Tension is taken as positive and compression as negative.
- Example: a steel rod of diameter 10 mm carries a tensile load of 20 kN. Its area is $A = \pi d^2/4 = 78.5\ \text{mm}^2$, so $\sigma = 20\,000/78.5 \approx 255\ \text{MPa}$.
- **Engineering (normal) strain** is the change in length divided by the original length:
$$\varepsilon = \frac{\Delta L}{L_0}$$
- Strain is dimensionless (often quoted as microstrain, $\mu\varepsilon = 10^{-6}$).
- **Shear stress** acts parallel to the surface: $\tau = V/A$.

## Hooke's law and Young's modulus

- In the linear elastic range, stress is proportional to strain:
$$\sigma = E\varepsilon$$
- $E$ is **Young's modulus** (modulus of elasticity), the slope of the linear part of the stress-strain curve. It has units of pressure.
- Typical values: steel $E \approx 200\ \text{GPa}$; aluminium $E \approx 69\ \text{GPa}$ (so steel is about three times stiffer); titanium about 110 GPa.
- Axial elongation of a uniform bar under load $F$ is
$$\delta = \frac{FL}{AE}$$
- Elastic means the material returns to its original shape when the load is removed.
- Stiffness (resistance to elastic deformation) is a different property from strength (resistance to yielding or fracture).

## Poisson's ratio

- When a bar is stretched axially, it contracts laterally. Poisson's ratio is
$$\nu = -\frac{\varepsilon_{lateral}}{\varepsilon_{axial}}$$
- Typical values: steel $\nu \approx 0.30$; aluminium $\nu \approx 0.33$; rubber approaches 0.5.
- For isotropic materials, $\nu$ lies between $-1$ and $0.5$, and for most metals between 0.25 and 0.35.
- The shear modulus is related to $E$ by $G = \dfrac{E}{2(1+\nu)}$.

## The stress-strain curve

Landmarks of a tensile test on a ductile metal such as mild steel, in order:

1. **Proportional limit:** the end of the straight line where Hooke's law holds.
2. **Elastic limit:** the largest stress without permanent deformation (very close to the proportional limit).
3. **Yield point (yield strength $\sigma_y$):** the stress at which significant plastic (permanent) deformation begins. For metals without a clear yield point, the **0.2% offset method** is used: draw a line parallel to the elastic slope, offset by a strain of 0.002.
4. **Strain hardening:** the stress rises further as the material is plastically deformed.
5. **Ultimate tensile strength (UTS, $\sigma_u$):** the maximum engineering stress on the curve. Necking begins here.
6. **Fracture:** the specimen breaks. On the engineering curve the stress falls after UTS because the original area $A_0$ is used.

- A **ductile** material undergoes large plastic strain before fracture; a **brittle** material (cast iron, glass) fractures with little plastic deformation.
- True stress uses the instantaneous area, so it keeps rising until fracture.
- Mild steel has a yield strength of roughly 250 MPa.

## Factor of safety

- The factor of safety (FoS) compares the capacity of a member to the load it actually carries:
$$\text{FoS} = \frac{\text{failure stress}}{\text{allowable (working) stress}}$$
- For ductile materials the failure stress is usually the yield strength; for brittle materials it is the ultimate strength.
- Example: yield strength 250 MPa and working stress 100 MPa give FoS $= 2.5$.
- The allowable stress is $\sigma_{allow} = \sigma_y/\text{FoS}$.
- A FoS below 1 means the member fails.

## Beam bending

- For a beam in pure bending about its neutral axis, the bending stress at distance $y$ from the neutral axis is
$$\sigma = \frac{My}{I}$$
where $M$ is the bending moment and $I$ is the second moment of area (area moment of inertia) of the cross-section about the neutral axis.
- Stress varies linearly through the depth: zero at the neutral axis and a maximum at the outer fibre, $y = c$.
- The maximum stress is $\sigma_{max} = \dfrac{Mc}{I} = \dfrac{M}{S}$, where $S = I/c$ is the section modulus.
- For a rectangle of width $b$ and height $h$, bending about the horizontal centroidal axis:
$$I = \frac{bh^3}{12}, \qquad c = \frac{h}{2}, \qquad S = \frac{bh^2}{6}$$
- For a solid circle of diameter $d$: $I = \dfrac{\pi d^4}{64}$.
- Because $I$ depends on $h^3$, making a beam deeper is far more effective than making it wider.

## Worked example: cantilever beam

A steel cantilever of length $L = 2\ \text{m}$ has a rectangular section with $b = 50\ \text{mm}$ and $h = 100\ \text{mm}$. A point load $P = 1\ \text{kN}$ acts downward at the free end. Take $E = 200\ \text{GPa}$ and $\sigma_y = 250\ \text{MPa}$.

- The maximum moment occurs at the fixed support: $M_{max} = PL = 1000 \times 2 = 2000\ \text{N·m}$.
- Second moment of area: $I = \dfrac{0.05 \times 0.1^3}{12} = 4.17 \times 10^{-6}\ \text{m}^4$.
- Maximum stress, with $c = 0.05\ \text{m}$:
$$\sigma_{max} = \frac{2000 \times 0.05}{4.17 \times 10^{-6}} \approx 24\ \text{MPa}$$
This is tensile on the top fibre and compressive on the bottom fibre at the support.
- Factor of safety against yielding: $250/24 \approx 10.4$.
- Tip deflection of a cantilever with an end load:
$$\delta = \frac{PL^3}{3EI} = \frac{1000 \times 2^3}{3 \times 200\times10^{9} \times 4.17\times10^{-6}} \approx 3.2\ \text{mm}$$
