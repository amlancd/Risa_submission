"""Next-edition target model. Every input is either a 2025 dataset FACT or a labelled ASSUMPTION.
Two registrant classes, because 2025 shows they behave differently:
  peer  = ambassadors, college partnerships, referrals, organic search, community groups
  paid  = paid social, creator partners"""
import json
F = dict(  # FACTS: CampusFest 2025, de-duplicated (same numbers as tests/engine.test.mjs)
 spend={'amb':42000,'paid':93000,'creator':59000,'college':31000,'referral':19000,'organic':14000,'community':16000},
 reg={'amb':520,'paid':680,'creator':350,'college':450,'referral':350,'organic':250,'community':200},
 conf={'amb':480,'paid':580,'creator':290,'college':420,'referral':320,'organic':225,'community':185},
 att={'amb':390,'paid':340,'creator':175,'college':385,'referral':275,'organic':195,'community':165},
 imp={'amb':136929,'paid':325693,'creator':209666,'college':150205,'referral':72438,'organic':68402,'community':65682},
 stuck={'peer':53,'paid':64},      # waitlisted + interested at event start (never confirmed)
 gate_lost=60,                     # confirmed registrants at the gate with no verified admission (all ambassador-sourced)
 walkins=125, visitors=2050, budget=300000)
PEER=['amb','college','referral','organic','community']; PAID=['paid','creator']
s=lambda d,ks: sum(d[k] for k in ks)
f = dict(
 peer_reg=s(F['reg'],PEER), paid_reg=s(F['reg'],PAID),
 seeded_peer=s(F['reg'],PEER)-F['reg']['referral'], seeded_paid=s(F['reg'],PAID),
 k=F['reg']['referral']/(s(F['reg'],F['reg'])-F['reg']['referral']),
 conf_peer=s(F['conf'],PEER)/s(F['reg'],PEER), conf_paid=s(F['conf'],PAID)/s(F['reg'],PAID),
 show_peer=s(F['att'],PEER)/s(F['conf'],PEER), show_paid=s(F['att'],PAID)/s(F['conf'],PAID),
 cost_reg_amb_college=(F['spend']['amb']+F['spend']['college'])/(F['reg']['amb']+F['reg']['college']),
 cost_reg_paid=s(F['spend'],PAID)/s(F['reg'],PAID), cost_reg_referral=F['spend']['referral']/F['reg']['referral'],
 cost_att_peer=s(F['spend'],PEER)/s(F['att'],PEER), cost_att_paid=s(F['spend'],PAID)/s(F['att'],PAID),
 imp_per_reg_peer=s(F['imp'],PEER)/s(F['reg'],PEER), imp_per_reg_paid=s(F['imp'],PAID)/s(F['reg'],PAID),
 stuck_share_peer=F['stuck']['peer']/s(F['reg'],PEER), stuck_share_paid=F['stuck']['paid']/s(F['reg'],PAID),
 cost_per_visitor=s(F['spend'],F['spend'])/F['visitors'],
 paid_share_spend=s(F['spend'],PAID)/s(F['spend'],F['spend']), paid_share_att=s(F['att'],PAID)/s(F['att'],F['att']),
 noshow_paid=s(F['conf'],PAID)-s(F['att'],PAID), noshow_all=s(F['conf'],F['conf'])-s(F['att'],F['att']))

def visitors(st):
    seeded = st['seeded_peer']+st['seeded_paid']
    peer_reg = st['seeded_peer'] + st['k']*seeded      # referral registrations behave like peer registrations (2025 fact)
    paid_reg = st['seeded_paid']
    cp = f['conf_peer'] + st['recover']*f['stuck_share_peer']; cd = f['conf_paid'] + st['recover']*f['stuck_share_paid']
    sp = 1-(1-f['show_peer'])*(1-st['noshow_cut']);          sd = 1-(1-f['show_paid'])*(1-st['noshow_cut'])
    conf = peer_reg*cp + paid_reg*cd
    att = peer_reg*cp*sp + paid_reg*cd*sd
    return dict(seeded=seeded, referral_reg=st['k']*seeded, reg=peer_reg+paid_reg, confirmed=conf, attended=att, walkins=st['walk'], visitors=att+st['walk'],
                confirm_rate=conf/(peer_reg+paid_reg), show_rate=att/conf, impressions=paid_reg*f['imp_per_reg_paid']+peer_reg*f['imp_per_reg_peer'])

S2025 = dict(seeded_peer=f['seeded_peer'], seeded_paid=f['seeded_paid'], k=f['k'], recover=0, noshow_cut=0, walk=F['walkins'])
assert round(visitors(S2025)['visitors'])==2050

# BUDGET (ASSUMPTION: the same INR 3.0 lakh approved limit as the 2025 revised plan)
B = dict(organic_community=30000, ambassadors_colleges_2025_level=73000, ambassadors_colleges_expansion=37000, competition_league=30000,
         paid_creator_performance=50000, squad_referrals=50000, showup_engine=20000, reserve=10000)
assert sum(B.values())==F['budget']

def levers(sat, paid_cost, k, recover, noshow_cut, extra_walk):
    c = f['cost_reg_amb_college']*sat   # ASSUMPTION: scaled peer outreach costs `sat` x the 2025 average per registration
    return [
     ('E  Cut paid/creator spend 152k -> 50k', dict(seeded_paid=B['paid_creator_performance']/paid_cost)),
     ('C  Ambassador league expansion (+37k, +10k reserve)', dict(seeded_peer_add=(B['ambassadors_colleges_expansion']+B['reserve'])/c)),
     ('D  Competition league (+30k)', dict(seeded_peer_add=B['competition_league']/c)),
     ('B  Squad referrals: k %.2f -> %.2f' % (f['k'], k), dict(k=k)),
     ('B  Day-2 bring-a-friend', dict(walk=F['walkins']+extra_walk)),
     ('A  Show-up engine: clear waitlist/interested (recover %d%%)' % (recover*100), dict(recover=recover)),
     ('A  Show-up engine: reminders cut no-shows by %d%%' % (noshow_cut*100), dict(noshow_cut=noshow_cut)),
    ]
def run(name, **kw):
    st = dict(S2025); cur = visitors(st)['visitors']; bridge=[('2025 actual', round(cur))]
    for label, ch in levers(**kw):
        ch = dict(ch)
        if 'seeded_peer_add' in ch: st['seeded_peer'] += ch.pop('seeded_peer_add')
        st.update(ch); new = visitors(st)['visitors']; bridge.append((label, round(new-cur))); cur=new
    r = visitors(st)
    out = {k:(round(v,4) if k.endswith('rate') else round(v)) for k,v in r.items()}
    out.update(name=name, inputs=kw, bridge=bridge, growth_vs_2025=round(r['visitors']/F['visitors']-1,3), cost_per_visitor=round(F['budget']/r['visitors'],1),
               referral_cost_per_reg=round(B['squad_referrals']/r['referral_reg'],1), peak_day_at_2025_day_mix=round(r['visitors']*1430/2050),
               seeded_peer=round(st['seeded_peer']), seeded_paid=round(st['seeded_paid']))
    return out
base    = run('Base',    sat=1.5, paid_cost=f['cost_reg_paid'], k=0.30, recover=0.6, noshow_cut=0.15, extra_walk=100)
stretch = run('Stretch', sat=1.2, paid_cost=110,               k=0.45, recover=0.9, noshow_cut=0.25, extra_walk=225)
# sensitivities on the base case
def alt(**kw):
    a = dict(sat=1.5, paid_cost=f['cost_reg_paid'], k=0.30, recover=0.6, noshow_cut=0.15, extra_walk=100); a.update(kw); return run('x', **a)['visitors']
sens = {'base': base['visitors'], 'k stays at 2025 level (0.14)': alt(k=f['k']), 'no reminder effect': alt(noshow_cut=0), 'peer cost 2.0x instead of 1.5x': alt(sat=2.0),
        'no day-2 loop': alt(extra_walk=0), 'all four fail together': alt(k=f['k'], noshow_cut=0, sat=2.0, extra_walk=0)}
print(json.dumps(dict(facts={k:round(v,4) for k,v in f.items()}, budget=B, base=base, stretch=stretch, sensitivity=sens), indent=1))

# ---- Prioritisation: confidence-weighted base-case visitors per INR 1,000 ----
st = dict(S2025); c = f['cost_reg_amb_college']*1.5
st.update(seeded_paid=B['paid_creator_performance']/f['cost_reg_paid'], seeded_peer=f['seeded_peer']+(B['ambassadors_colleges_expansion']+B['reserve']+B['competition_league'])/c, k=0.30, walk=225, recover=0.6, noshow_cut=0.15)
full = visitors(st)['visitors']; no_paid = visitors({**st, 'seeded_paid':0})['visitors']
bridge = dict(base['bridge'])
bets = [  # name, base incremental visitors, budget INR, confidence (JUDGEMENT)
 ('C Ambassador league', 379, 47000, 0.7), ('A Show-up engine', 52+72, 20000, 0.8), ('B Squads + day-2 loop', 306+100, 50000, 0.5),
 ('E Performance-priced paid/creators', round(full-no_paid), 50000, 0.6), ('D Competition league', 242, 30000, 0.4)]
print('retained paid contribution (leave-one-out):', round(full-no_paid))
for n,v,b,cf in sorted(bets, key=lambda x:-x[1]*x[3]/x[2]):
    print(f'{n:38s} visitors {v:4d}  budget {b:6d}  INR/visitor {b/v:6.0f}  confidence {cf}  score {v*cf/(b/1000):.1f}')
