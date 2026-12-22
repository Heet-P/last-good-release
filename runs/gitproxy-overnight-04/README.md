# Last Good Release · Morning handover

**22 December 2026 · 07:38 IST** &nbsp; | &nbsp; [Generated report](morning-report.md) · [Raw log](shift-log.json) · [Run summary](summary.json)

**No new GitProxy release to investigate.** The npm latest tag stayed at 2.4.0. The watch checked the tag and replayed the historical regression. It did not test the installed UI of 2.4.0.

| Overnight watch | Result |
| --- | --- |
| 01:07:00 to 07:38:07 IST | 6 h 31 min 07 s unattended |
| Scheduled checks | 14 of 14 completed, none late |
| Agent work | 14 investigations and 14 reviews |
| Errors | 0 |
| Historical replay | 1.19.2 and 2.1.1 contained the UI. 2.1.0 lacked it in all 14 checks. |

## One decision for the maintainer

**Keep the historical repair on hold for its own SonarQube scan.** In a separate installed-package experiment, the original 2.1.0 dashboard returned HTTP 404. A clean build of Tirion’s patch served HTML with HTTP 200. The passing Last Good Release gate covers the orchestrator. GitProxy already fixed the incident upstream in 2.1.1. [Repair evidence](../day2-live-01/result.json) · [Patch](../day2-live-01/gitproxy-repair.patch)

## What went wrong

An earlier attempt lost an npm fetch before the agents could run. Another stopped after its first cycle. This run used Windows Task Scheduler and a fresh run ID. The duration above comes entirely from this run.

The separate pull-the-plug test killed process 17264 during investigation. Process 16544 resumed at the investigator. None of the three completed checks ran again. [Process events](../demo-live-recorded-02/events.json) · [Omega audit](../demo-live-recorded-02/audit.json)

[Download the interactive report](https://raw.githubusercontent.com/Heet-P/last-good-release/main/runs/Morning-Report.html) and open the HTML file locally to explore individual checks, captured browser responses and the repair diff. This viewer was prepared from the saved evidence after the shift.
