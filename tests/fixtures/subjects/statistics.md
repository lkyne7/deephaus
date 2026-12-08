# Hypothesis Testing

## Hypotheses

A **hypothesis test** uses sample data to decide whether there is enough evidence against a claim about a population parameter. The claim being tested is the **null hypothesis**, $H_0$, which usually states "no effect" or "no difference" and always contains an equality, for example $H_0: \mu = \mu_0$. The **alternative hypothesis**, $H_1$ (or $H_a$), states what we suspect instead. A **two-sided** alternative is $H_1: \mu \neq \mu_0$; **one-sided** alternatives are $H_1: \mu > \mu_0$ or $H_1: \mu < \mu_0$. The alternative is chosen before looking at the data. The conclusion is phrased as either "reject $H_0$" or "fail to reject $H_0$"; we never "accept" the null hypothesis, because lack of evidence is not evidence of absence.

## Test statistic, p-value and significance level

A **test statistic** measures how far the sample result is from what $H_0$ predicts, in standard-error units. Its distribution when $H_0$ is true (the **null distribution**) is known.

The **p-value** is the probability, computed assuming $H_0$ is true, of obtaining a test statistic at least as extreme as the one observed. The **significance level** $\alpha$ is chosen in advance, commonly $0.05$ (also $0.01$ or $0.10$). The decision rule is: reject $H_0$ if $p \le \alpha$. Equivalently, reject if the test statistic falls in the **rejection region** (critical region) bounded by the critical value.

## Type I and Type II errors

| | $H_0$ true | $H_0$ false |
|---|---|---|
| Reject $H_0$ | Type I error (probability $\alpha$) | Correct decision |
| Fail to reject $H_0$ | Correct decision | Type II error (probability $\beta$) |

- A **Type I error** is a false positive: rejecting a true null hypothesis. Its probability equals the significance level, $P(\text{Type I}) = \alpha$.
- A **Type II error** is a false negative: failing to reject a false null hypothesis, with probability $\beta$.
- The **power** of a test is $1 - \beta$, the probability of correctly rejecting a false $H_0$.
- Power increases with larger sample size $n$, larger true effect size, smaller population variability, and larger $\alpha$. For fixed $n$, lowering $\alpha$ raises $\beta$.

## One-sample t-test

To test $H_0: \mu = \mu_0$ when the population standard deviation is unknown, use the sample mean $\bar{x}$, sample standard deviation $s$ and sample size $n$:

$$t = \frac{\bar{x} - \mu_0}{s/\sqrt{n}}.$$

If the data are drawn from a normal population (or $n$ is large), $t$ follows a Student's $t$ distribution with $n - 1$ degrees of freedom under $H_0$. The quantity $s/\sqrt{n}$ is the **standard error** of the mean.

### Worked example

A manufacturer claims that its batteries last $50$ hours on average. A tester samples $n = 16$ batteries and finds $\bar{x} = 52.0$ hours with $s = 6.0$ hours. Test $H_0: \mu = 50$ against $H_1: \mu \neq 50$ at $\alpha = 0.05$.

The standard error is $6.0/\sqrt{16} = 1.5$, so

$$t = \frac{52.0 - 50}{1.5} = 1.333, \qquad \text{df} = 15.$$

The two-sided critical value is $t_{0.025,\,15} = 2.131$. Since $|1.333| < 2.131$, we fail to reject $H_0$. The two-sided p-value is approximately $0.20$, well above $0.05$. There is not enough evidence that the mean differs from $50$ hours.

## Link to confidence intervals

A $(1-\alpha)$ confidence interval for $\mu$ is

$$\bar{x} \pm t_{\alpha/2,\,n-1}\,\frac{s}{\sqrt{n}}.$$

A two-sided test at level $\alpha$ rejects $H_0: \mu = \mu_0$ exactly when $\mu_0$ lies outside the $(1-\alpha)$ confidence interval. In the example, the $95\%$ interval is $52.0 \pm 2.131 \times 1.5 = 52.0 \pm 3.20$, i.e. $(48.80,\ 55.20)$, which contains $50$, consistent with failing to reject.

## Common misconceptions about p-values

- The p-value is **not** the probability that $H_0$ is true. It is $P(\text{data this extreme} \mid H_0)$, not $P(H_0 \mid \text{data})$.
- A p-value of $0.03$ does **not** mean a $3\%$ chance the result is due to chance alone.
- A large p-value does not prove $H_0$; it may reflect low power or a small sample.
- "Statistically significant" does not mean "practically important": with a huge $n$, a trivial difference can give a tiny p-value.
- The threshold $0.05$ is a convention, not a law of nature; $p = 0.049$ and $p = 0.051$ carry nearly identical evidence.
- The p-value is not the probability of a Type I error; that is $\alpha$, fixed before the data are seen.
- Running many tests inflates the chance of at least one false positive: with $m$ independent tests at level $\alpha$, it is $1 - (1-\alpha)^m$, which for $m = 20$ and $\alpha = 0.05$ is about $0.64$. The **Bonferroni correction** tests each at $\alpha/m$.

## Choosing between one-sided and two-sided tests

For a one-sided test with $H_1: \mu > \mu_0$, the p-value is the upper-tail probability $P(T \ge t)$; in the battery example, $t = 1.333$ with $15$ degrees of freedom would give a one-sided p-value of about $0.10$, which is half of the two-sided value because the $t$ distribution is symmetric. A one-sided test must be justified before seeing the data; switching to it afterwards to reach significance is improper. When $\alpha = 0.05$, the one-sided critical value for $15$ degrees of freedom is $1.753$, lower than the two-sided $2.131$.

## Power and sample size

Power depends on the true mean. If the true mean is farther from $\mu_0$, the test is more likely to detect it. Doubling $n$ shrinks the standard error by a factor of $\sqrt{2}$, not $2$, so gains in power show diminishing returns. A common design target is power $0.80$ at the smallest effect worth detecting.
