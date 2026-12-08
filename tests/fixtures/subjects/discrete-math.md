# Proofs and Number Theory

## Proof by induction

To prove a statement $P(n)$ for all integers $n \ge n_0$, show two things:

1. **Base case:** $P(n_0)$ is true.
2. **Inductive step:** for every $k \ge n_0$, if $P(k)$ is true (the **inductive hypothesis**), then $P(k+1)$ is true.

Together these imply $P(n)$ for all $n \ge n_0$, by the principle of mathematical induction. **Strong induction** allows the hypothesis that $P(j)$ holds for all $n_0 \le j \le k$.

**Claim.** For every integer $n \ge 1$,

$$\sum_{i=1}^{n} (2i - 1) = 1 + 3 + 5 + \cdots + (2n-1) = n^2.$$

*Proof.* Base case: for $n = 1$ the left side is $1$ and the right side is $1^2 = 1$.

Inductive step: assume $\sum_{i=1}^{k}(2i-1) = k^2$ for some $k \ge 1$. Then

$$\sum_{i=1}^{k+1}(2i-1) = k^2 + (2(k+1) - 1) = k^2 + 2k + 1 = (k+1)^2.$$

So $P(k+1)$ holds, and by induction the claim is true for all $n \ge 1$. $\blacksquare$

## Proof by contradiction

To prove a statement $S$, assume $\neg S$ and derive a contradiction.

**Theorem.** $\sqrt{2}$ is irrational.

*Proof.* Suppose $\sqrt{2} = a/b$ with $a, b$ integers, $b \ne 0$, in lowest terms (so $\gcd(a,b) = 1$). Squaring gives $a^2 = 2b^2$, so $a^2$ is even, which forces $a$ to be even (the square of an odd number is odd). Write $a = 2c$. Then $4c^2 = 2b^2$, so $b^2 = 2c^2$, and $b$ is even as well. Both $a$ and $b$ are divisible by $2$, contradicting $\gcd(a,b) = 1$. Hence $\sqrt{2}$ is irrational. $\blacksquare$

## Modular arithmetic

For an integer $m \ge 2$, we write $a \equiv b \pmod{m}$ if $m \mid (a - b)$. Congruence modulo $m$ is an equivalence relation, and it respects addition and multiplication: if $a \equiv b$ and $c \equiv d \pmod m$, then $a + c \equiv b + d$ and $ac \equiv bd \pmod m$. Division needs care. An integer $a$ has a **multiplicative inverse** modulo $m$ if and only if $\gcd(a, m) = 1$. For example, $3 \cdot 5 = 15 \equiv 1 \pmod 7$, so $3^{-1} \equiv 5 \pmod 7$. The set of residues is $\mathbb{Z}_m = \{0, 1, \dots, m-1\}$.

## Greatest common divisor and the Euclidean algorithm

The **greatest common divisor** $\gcd(a,b)$ is the largest positive integer dividing both $a$ and $b$. Integers are **coprime** if their gcd is $1$. The Euclidean algorithm rests on the identity

$$\gcd(a, b) = \gcd(b, a \bmod b),$$

and terminates when the remainder is $0$; the last nonzero remainder is the gcd.

**Example.** Compute $\gcd(252, 198)$:

$$\begin{aligned} 252 &= 1 \cdot 198 + 54, \\ 198 &= 3 \cdot 54 + 36, \\ 54 &= 1 \cdot 36 + 18, \\ 36 &= 2 \cdot 18 + 0. \end{aligned}$$

The last nonzero remainder is $18$, so $\gcd(252, 198) = 18$.

## Bézout's identity

**Bézout's identity.** For integers $a, b$ not both zero, there exist integers $x, y$ such that

$$ax + by = \gcd(a, b).$$

The integers $x, y$ are found by back-substitution in the Euclidean algorithm (the **extended Euclidean algorithm**). From the example above:

$$18 = 54 - 36 = 54 - (198 - 3\cdot 54) = 4\cdot 54 - 198 = 4(252 - 198) - 198 = 4\cdot 252 - 5 \cdot 198.$$

So $x = 4$ and $y = -5$; check: $1008 - 990 = 18$. Consequently, $ax \equiv 1 \pmod m$ is solvable exactly when $\gcd(a, m) = 1$, and the Bézout coefficient $x$ is then the inverse of $a$ modulo $m$. Bézout coefficients are not unique.

## Fermat's little theorem

**Theorem (Fermat's little theorem).** If $p$ is prime and $p \nmid a$, then

$$a^{p-1} \equiv 1 \pmod{p}.$$

Equivalently, $a^p \equiv a \pmod p$ for every integer $a$. For instance, $2^{10} = 1024 = 93 \cdot 11 + 1 \equiv 1 \pmod{11}$.

**Application.** Compute $3^{100} \bmod 7$. Since $3^{6} \equiv 1 \pmod 7$ and $100 = 16 \cdot 6 + 4$,

$$3^{100} = (3^6)^{16}\cdot 3^4 \equiv 3^4 = 81 = 11 \cdot 7 + 4 \equiv 4 \pmod 7.$$

The theorem also gives inverses modulo a prime: $a^{-1} \equiv a^{p-2} \pmod p$. It fails for composite moduli in general, but **Euler's theorem** extends it: if $\gcd(a, n) = 1$, then $a^{\varphi(n)} \equiv 1 \pmod n$, where $\varphi(n)$ counts the integers in $\{1,\dots,n\}$ coprime to $n$. For a prime $p$, $\varphi(p) = p - 1$.

## Further results used with these tools

- **Division algorithm:** for integers $a$ and $b > 0$ there are unique integers $q$ and $r$ with $a = qb + r$ and $0 \le r < b$. The Euclidean algorithm repeats this step on $(b, r)$.
- **Euclid's lemma:** if a prime $p$ divides $ab$, then $p \mid a$ or $p \mid b$. It follows from Bézout's identity and underlies the **fundamental theorem of arithmetic**: every integer greater than $1$ factors uniquely into primes, up to order.
- **Linear congruences:** $ax \equiv b \pmod m$ has a solution if and only if $\gcd(a, m) \mid b$. When $\gcd(a,m) = 1$ the solution is unique modulo $m$. For example, $3x \equiv 4 \pmod 7$ gives $x \equiv 5 \cdot 4 = 20 \equiv 6 \pmod 7$.
- **Chinese remainder theorem:** if $m_1, \dots, m_k$ are pairwise coprime, the system $x \equiv a_i \pmod{m_i}$ has a unique solution modulo $m_1 m_2 \cdots m_k$.
- **Infinitely many primes (Euclid, by contradiction):** if $p_1, \dots, p_n$ were all the primes, then $N = p_1 p_2 \cdots p_n + 1$ would have a prime factor, which cannot be any $p_i$ because each leaves remainder $1$ on division into $N$. This is a contradiction.
- **Well-ordering principle:** every nonempty set of positive integers has a least element. It is logically equivalent to the principle of induction.
