"""Convert the original Attendee Dataset.xlsx into data/seed.json (raw rows, duplicates kept)."""
import sys, json, datetime
import openpyxl
src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, data_only=True)
SHEETS = {  # sheet name -> (table, columns kept)
 "Event": ("event", ["event_name","history_start","history_end","event_starts_at","event_ends_at","timezone","currency","fictional"]),
 "Targets": ("targets", ["effective_at","identified_external_people_goal","registration_goal","unique_external_visitors_goal","marketing_budget_inr","target_version"]),
 "Campaigns": ("campaigns", ["campaign_id","campaign_name","channel","target_audience","objective","owner_id","owner_name","created_at","planned_start_at","planned_end_at"]),
 "Daily Marketing": ("daily", ["activity_id","campaign_id","activity_date","impressions","clicks","reported_reach","landing_page_sessions","registration_starts","marketing_spend_inr","platform"]),
 "People": ("people", ["person_id","person_name","person_type","first_seen_at","first_touch_source","first_campaign_id","owner_id"]),
 "Interest and Engagement": ("interactions", ["interaction_id","person_id","campaign_id","occurred_at","event_type"]),
 "Registrations": ("registrations", ["registration_id","person_id","campaign_id","registered_at"]),
 "Registration History": ("history", ["history_id","registration_id","person_id","effective_at","status"]),
 "Check-ins": ("checkins", ["event_id","person_id","registration_id","campaign_id","occurred_at","result","verification","source"]),
}
DATE_ONLY = {"activity_date","history_start","history_end"}
def conv(col, v):
    if isinstance(v, datetime.datetime):
        return v.strftime("%Y-%m-%d") if col in DATE_ONLY else v.strftime("%Y-%m-%dT%H:%M:%S")
    if isinstance(v, float) and v.is_integer(): return int(v)
    return v
tables, owners = {}, {}
for sheet,(name,cols) in SHEETS.items():
    ws = wb[sheet]; it = ws.iter_rows(values_only=True); hdr = list(next(it)); idx = [hdr.index(c) for c in cols]
    oi = (hdr.index("owner_id"), hdr.index("owner_name")) if "owner_id" in hdr and "owner_name" in hdr else None
    rows = []
    for r in it:
        if all(v is None for v in r): continue
        rows.append([conv(c, r[i]) for c,i in zip(cols, idx)])
        if oi and r[oi[0]]: owners[r[oi[0]]] = r[oi[1]]
    tables[name] = {"columns": cols, "rows": rows}
tables["owners"] = {"columns":["owner_id","owner_name"], "rows": sorted([k,v] for k,v in owners.items())}
json.dump({"source":"Attendee Dataset.xlsx (RISA Growth APM assignment, Challenge A) - raw rows, import duplicates kept","tables":tables}, open(out,"w"), separators=(",",":"), ensure_ascii=False)
print({k:len(v["rows"]) for k,v in tables.items()}); print(tables["owners"]["rows"])
