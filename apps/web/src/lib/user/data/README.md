# University registry

`world-universities.json` is a minimized copy of Hipo's
[World University Domains and Names](https://github.com/Hipo/university-domains-list).
It contains only `name`, `country`, `alpha_two_code`, and `domains`.

The registry provides canonical search and domain matching. A selection remains
unverified until the user completes the email OTP flow. A university in this
registry is accepted even when SWOT lists its domain as abused: that list guards
JetBrains licences, and verification here only opens that university's decks.

The first domain of each entry stands for the university: it is stored on
verified profiles and compared for university decks. When refreshing the file,
keep the order of `domains`, or move stored values with a migration like
`20270104120000_canonical_university_domains.sql`. Schools and domains the
registry is missing are added in `../universities.ts`.
