# Electromagnetism

## Coulomb's law

The electrostatic force between two point charges $q_1$ and $q_2$ separated by a distance $r$ in vacuum is

$$\vec{F} = k\,\frac{q_1 q_2}{r^2}\,\hat{r}, \qquad k = \frac{1}{4\pi\varepsilon_0} = 8.99\times10^{9}\ \mathrm{N\,m^2\,C^{-2}}$$

- The permittivity of free space is $\varepsilon_0 = 8.85\times10^{-12}\ \mathrm{C^2\,N^{-1}\,m^{-2}}$.
- Like charges repel and unlike charges attract. The force is along the line joining the charges and follows an inverse-square law.
- The elementary charge is $e = 1.602\times10^{-19}\ \mathrm{C}$. Charge is quantised and conserved.
- Example: $q_1 = 2.0\ \mu\mathrm{C}$ and $q_2 = 3.0\ \mu\mathrm{C}$ at $r = 0.30\ \mathrm{m}$ give $F = (8.99\times10^9)(2.0\times10^{-6})(3.0\times10^{-6})/(0.30)^2 \approx 0.60\ \mathrm{N}$ (repulsive).

## Electric field

The electric field is the force per unit positive test charge, $\vec{E} = \vec{F}/q$, in $\mathrm{N/C}$ (equivalently $\mathrm{V/m}$). For a point charge $Q$,

$$\vec{E} = \frac{kQ}{r^2}\,\hat{r}$$

For example, $Q = 1.0\ \mathrm{nC}$ at $r = 0.10\ \mathrm{m}$ gives $E \approx 9.0\times10^{2}\ \mathrm{N/C}$. Fields from several charges add as vectors (superposition). Field lines start on positive charges and end on negative charges, and they never cross.

## Gauss's law

The electric flux through a surface is $\Phi_E = \int \vec{E}\cdot d\vec{A}$. Gauss's law states that the net flux through any closed surface is proportional to the enclosed charge:

$$\oint \vec{E}\cdot d\vec{A} = \frac{Q_\mathrm{enc}}{\varepsilon_0}$$

It is most useful for symmetric charge distributions.

- Point charge or sphere (outside): $E = \dfrac{Q}{4\pi\varepsilon_0 r^2}$.
- Infinite line charge $\lambda$: $E = \dfrac{\lambda}{2\pi\varepsilon_0 r}$.
- Infinite sheet of charge $\sigma$: $E = \dfrac{\sigma}{2\varepsilon_0}$.
- Inside a conductor in electrostatic equilibrium, $\vec{E} = 0$ and any net charge sits on the surface.

## Maxwell's equations

| Law | Integral form | Differential form |
|---|---|---|
| Gauss (electric) | $\displaystyle\oint \vec{E}\cdot d\vec{A} = \frac{Q_\mathrm{enc}}{\varepsilon_0}$ | $\nabla\cdot\vec{E} = \dfrac{\rho}{\varepsilon_0}$ |
| Gauss (magnetic) | $\displaystyle\oint \vec{B}\cdot d\vec{A} = 0$ | $\nabla\cdot\vec{B} = 0$ |
| Faraday | $\displaystyle\oint \vec{E}\cdot d\vec{l} = -\frac{d\Phi_B}{dt}$ | $\nabla\times\vec{E} = -\dfrac{\partial\vec{B}}{\partial t}$ |
| Ampere-Maxwell | $\displaystyle\oint \vec{B}\cdot d\vec{l} = \mu_0\left(I_\mathrm{enc} + \varepsilon_0\frac{d\Phi_E}{dt}\right)$ | $\nabla\times\vec{B} = \mu_0\vec{J} + \mu_0\varepsilon_0\dfrac{\partial\vec{E}}{\partial t}$ |

- The second equation says there are no magnetic monopoles, so magnetic field lines form closed loops.
- The term $\mu_0\varepsilon_0\,\partial\vec{E}/\partial t$ is Maxwell's displacement current. Without it, Ampere's law would be inconsistent with charge conservation.
- Here $\mu_0 = 4\pi\times10^{-7}\ \mathrm{T\,m/A}$ is the permeability of free space and $\rho$ is the charge density.

## Faraday's law and Lenz's law

The magnetic flux through a surface is $\Phi_B = \int \vec{B}\cdot d\vec{A}$, with unit the weber, $1\ \mathrm{Wb} = 1\ \mathrm{T\,m^2}$. A changing flux induces an electromotive force (emf) in a loop:

$$\mathcal{E} = -\frac{d\Phi_B}{dt}$$

For a coil of $N$ turns, $\mathcal{E} = -N\,d\Phi_B/dt$.

Lenz's law gives the minus sign. The induced current flows in the direction that opposes the change in flux that produced it. This follows from conservation of energy.

Example: a loop of area $0.020\ \mathrm{m^2}$ perpendicular to a field that rises uniformly from 0 to $0.50\ \mathrm{T}$ in $0.10\ \mathrm{s}$ has $|\mathcal{E}| = (0.020)(0.50)/0.10 = 0.10\ \mathrm{V}$.

A conducting rod of length $l$ moving at speed $v$ perpendicular to a field $B$ has a motional emf $\mathcal{E} = Blv$.

## Lorentz force

A charge $q$ moving with velocity $\vec{v}$ in electric and magnetic fields feels

$$\vec{F} = q\left(\vec{E} + \vec{v}\times\vec{B}\right)$$

- The magnetic part has magnitude $qvB\sin\theta$ and is perpendicular to both $\vec{v}$ and $\vec{B}$, so it does no work and changes the direction of motion, not the speed.
- For $\vec{v}\perp\vec{B}$, the charge moves in a circle of radius $r = \dfrac{mv}{qB}$, with angular frequency $\omega = qB/m$ (the cyclotron frequency).
- Example: a proton ($m = 1.67\times10^{-27}\ \mathrm{kg}$) at $1.0\times10^{6}\ \mathrm{m/s}$ in $0.50\ \mathrm{T}$ has $r \approx 2.1\ \mathrm{cm}$.
- The SI unit of magnetic field is the tesla, $1\ \mathrm{T} = 1\ \mathrm{N\,A^{-1}\,m^{-1}}$.

## Electromagnetic waves and the speed of light

In vacuum, with no charges or currents ($\rho = 0$, $\vec{J} = 0$), taking the curl of Faraday's law and using Ampere-Maxwell gives a wave equation:

$$\nabla^2\vec{E} = \mu_0\varepsilon_0\,\frac{\partial^2\vec{E}}{\partial t^2}$$

The wave speed is

$$c = \frac{1}{\sqrt{\mu_0\varepsilon_0}} = \frac{1}{\sqrt{(4\pi\times10^{-7})(8.85\times10^{-12})}} \approx 3.00\times10^{8}\ \mathrm{m/s}$$

- Maxwell identified light as an electromagnetic wave from this agreement.
- In a plane wave, $\vec{E}$ and $\vec{B}$ are perpendicular to each other and to the direction of propagation $\vec{E}\times\vec{B}$, and $E = cB$.
