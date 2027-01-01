# Marketplace listing draft (FRG-57)

Draft for the Atlassian Marketplace listing of the Burnup app (MVP). Texts in English (Marketplace language);
fill in the vendor details, links and screenshots before submitting.

## Basics

| Field | Value |
|---|---|
| Name | Burnup Charts: Baselines, Scope Log & Monte Carlo Forecast |
| Tagline (max 90) | Saved burnups for any Epic, release or JQL - with real scope history, baselines and forecasts |
| Category | Charts & diagramming; Project management; Reporting |
| Hosting | Cloud (Forge, Runs on Atlassian - no data leaves Atlassian) |
| Payment | Paid via Atlassian; free for up to 10 users |
| Pricing (proposal) | About the level of the leading burnup app: $0.70 per user per month at 11-100 users, lower per user above; annual = 10 x monthly |

## Highlights (3)

1. **Build once, show everywhere** - save a burnup for an Epic, a release, a hierarchy or any JQL, share it like a filter
   (users, groups, projects) and put it on any Jira dashboard. Sharing is the one guardrail: only people it is shared with
   see it, in the app and on dashboards - where they see totals, never issue details.
2. **Real scope history, not a guess** - daily snapshots keep issues that left the scope in the past and keep old
   estimates. A day-by-day scope log shows exactly what was added, removed or re-estimated.
3. **Plan vs reality** - freeze a baseline, add notes for events, and see the predicted date with an 85% Monte Carlo
   range and the chance of hitting your target. Logged work sits beside the burnup - against a planned cost in days, so you see budget burn next to scope burn. Epics and Initiatives show their own burnup right in the issue view. Put the same burnup on Confluence pages - live, or frozen on a date for status reports. Export everything to Excel, or the chart to PowerPoint as a native, editable chart.

## Description

Jira's built-in burnup works only on Scrum boards, only for one board's sprints, and cannot be put on a dashboard.
Burnup Charts works for anything you can describe: everything below an Epic or Initiative, a fix version, or a JQL query.

- Lines: Scope, Done, any status lines you define (e.g. In progress, In review), ideal line to a target date
- Measure: issue count, story points or any numeric field; default value for unestimated issues
- Daily snapshots from the day you save a burnup; before that, history is reconstructed from the issues' changelog
- Scope change log: added / removed / re-estimated issues per day (you only see issues you have access to)
- Baselines (up to 5 per burnup): scope and planned date frozen, scope growth and slip shown against them
- Notes on the chart: mark client requests, holidays, blocked weeks - visible to everyone who sees the chart
- Forecasts: current velocity and Monte Carlo (2,000 simulations from the last 12 weeks of throughput)
- Dashboard widget for the new Jira dashboards, refreshed at most hourly
- Excel export: summary, chart data, issues, scope changes and notes
- PowerPoint export: native, editable chart (data inside, restyle in PowerPoint) and a summary slide

## Data and privacy (for the listing's Privacy & Security tab)

- Runs entirely on Atlassian Forge; no external services, no egress (Runs on Atlassian)
- Stored in Forge storage (data residency follows the Jira site): burnup definitions (name, owner account id, scope,
  measure, sharing), daily line totals, scope membership (issue keys and measure values) and the scope change log
  (issue keys), baselines and notes written by burnup owners
- Not stored: issue summaries, descriptions, comments, user names or e-mails
- Charts in the app are computed in the viewer's browser with the viewer's own Jira permissions
- Deleting a burnup deletes its history and change log; retention of daily history and change log: 2 years
- Scopes: read:jira-work, read:jira-user, storage:app

## Screenshots to prepare (1280 x 800)

1. Burnup page: Epic burnup with status line, target, baseline, notes and Monte Carlo band
2. Scope changes list under the chart
3. Editor: scope below an Epic, measure story points, status lines
4. Sharing like filters (users, groups, projects)
5. Dashboard with two burnup widgets
6. Excel export opened (Summary and Scope changes sheets); PowerPoint slide with the editable chart

## Vendor

The app is listed under a **new Marketplace vendor** (not the hobly one). The Marketplace lists a Forge app only from the
developer space linked to the vendor that owns the listing (the Sprint Summary listing was blocked by exactly this).

1. Create the vendor (Marketplace partner profile) and a developer space linked to it.
2. Register the app there: `forge register` in that developer space -> new app id in `manifest.yml` (`app.id`).
   Preferred over transferring the current app (c928befb-...): a transfer needs an Atlassian support ticket (none on
   the 1st-2nd of a month), and the current app has no customers yet - only TEST/UAT data, which a new app id leaves
   behind (burnups are re-created once).
3. Give the CI/CD platform's Forge account access to the new developer space (deploys run through the platform).
4. Deploy development -> staging -> production with the new id, then create the listing from the developer console
   (Distribute -> Marketplace).

## Before submitting

- [ ] `forge eligibility -e production` reports Runs on Atlassian (development 2.5.0: eligible, checked 2027-01-01)
- [ ] App registered in the developer space of the new vendor (see "Vendor" below)
- [ ] Privacy policy, EULA (Atlassian standard EULA is fine), support URL and documentation page
- [ ] Pricing set in the Marketplace, free tier 1-10 users
- [ ] Production deployed with `licensing.enabled: true`; test a lapsed license on a non-production install
