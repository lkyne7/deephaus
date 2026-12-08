# Accounting and Corporate Finance Basics

## The accounting equation

$$\text{Assets} = \text{Liabilities} + \text{Owners' equity}$$

- **Assets:** resources the business controls (cash, receivables, inventory, equipment).
- **Liabilities:** obligations to outsiders (accounts payable, loans).
- **Equity:** the owners' residual claim, made up of share capital plus retained earnings. Retained earnings rise with revenue and fall with expenses and dividends.

Every transaction keeps the equation in balance.

## Double-entry bookkeeping

Each transaction is recorded in at least two accounts, and total debits must equal total credits.

| Account type | Increases with | Decreases with |
|---|---|---|
| Asset | Debit | Credit |
| Expense | Debit | Credit |
| Liability | Credit | Debit |
| Equity | Credit | Debit |
| Revenue | Credit | Debit |

Dividends (and owner drawings) are a debit because they reduce equity. A memory aid is DEAD-CLIC: Dividends, Expenses, Assets are debits; Capital, Liabilities, Income (revenue) are credits.

| Event | Debit | Credit | Amount |
|---|---|---|---|
| Owners invest cash | Cash | Share capital | \$50,000 |
| Buy equipment on credit | Equipment | Accounts payable | \$12,000 |
| Services provided on account | Accounts receivable | Service revenue | \$8,000 |
| Customer pays the account | Cash | Accounts receivable | \$5,000 |
| Pay rent in cash | Rent expense | Cash | \$2,000 |

## Accrual vs cash basis

- **Cash basis:** revenue and expenses are recorded when cash is received or paid.
- **Accrual basis:** revenue is recognised when earned, and expenses are recognised when incurred, to match them to the revenue they helped produce (the matching principle). Accrual accounting is required under IFRS and US GAAP.
- Example: a firm pays \$12,000 for a year's insurance on 1 January. On the accrual basis it is first a prepaid asset, and \$1,000 is expensed each month. Cash basis would expense all \$12,000 in January.
- Straight-line depreciation spreads cost less residual value over useful life: equipment costing \$12,000 with a \$2,000 residual value and a 5-year life gives \$2,000 of expense a year (debit depreciation expense, credit accumulated depreciation).
- Adjusting entries at period end cover depreciation, accrued wages, prepayments and unearned revenue.

## The three financial statements

1. **Income statement:** revenue minus expenses over a period, giving net income.
2. **Balance sheet:** assets, liabilities and equity at a single date.
3. **Statement of cash flows:** cash movements over a period, split into operating, investing and financing activities.

How they link:

- Net income from the income statement increases retained earnings on the balance sheet: ending retained earnings = beginning + net income - dividends.
- Under the indirect method the cash flow statement starts from net income and adds back non-cash items such as depreciation.
- Ending cash on the cash flow statement equals the cash line on the balance sheet.

## Time value of money

A dollar today is worth more than a dollar later because it can earn interest. With interest rate $r$ per period and $n$ periods:

$$FV = PV(1 + r)^n \qquad PV = \frac{FV}{(1 + r)^n}$$

For example, \$1,000 invested at 8% for 3 years grows to $1000 \times 1.08^3 \approx 1259.71$ dollars, so the present value of \$1,259.71 in 3 years is \$1,000. The present value of an annuity paying $C$ per period for $n$ periods is

$$PV = C \times \frac{1 - (1 + r)^{-n}}{r}$$

## NPV and IRR

$$NPV = \sum_{t=0}^{n} \frac{CF_t}{(1 + r)^t}$$

where $CF_0$ is the (negative) initial outlay. The **IRR** is the discount rate that makes NPV equal to zero.

- **NPV rule:** accept if $NPV > 0$; reject if $NPV < 0$.
- **IRR rule:** accept if IRR exceeds the required return (the hurdle rate).
- For mutually exclusive projects, NPV is preferred because it measures value added in money terms, and IRR can rank projects wrongly or give multiple answers when cash flows change sign more than once.

**Worked example.** A project costs \$10,000 and returns \$4,000, \$5,000 and \$6,000 at the ends of years 1 to 3. The required return is 10%.

- Year 1: $4000 / 1.10 = 3636.36$
- Year 2: $5000 / 1.10^2 = 4132.23$
- Year 3: $6000 / 1.10^3 = 4507.89$
- Sum of present values = \$12,276.48, so NPV = \$12,276.48 - \$10,000 = **\$2,276.48**. It is positive, so accept.
- The IRR is about 21.6%, well above 10%, which gives the same decision.

## WACC

The weighted average cost of capital is the firm's blended financing cost, used as the discount rate for projects of average risk:

$$WACC = \frac{E}{V}R_e + \frac{D}{V}R_d(1 - T_c)$$

where $E$ is the market value of equity, $D$ the market value of debt, $V = E + D$, $R_e$ the cost of equity, $R_d$ the pre-tax cost of debt and $T_c$ the corporate tax rate. Interest is tax deductible, so debt is cheaper after tax. The cost of equity can come from CAPM: $R_e = R_f + \beta(R_m - R_f)$.

Example: $E = 600$, $D = 400$, $R_e = 12\%$, $R_d = 6\%$, $T_c = 25\%$:

$$WACC = 0.6 \times 12\% + 0.4 \times 6\% \times 0.75 = 7.2\% + 1.8\% = 9.0\%$$
