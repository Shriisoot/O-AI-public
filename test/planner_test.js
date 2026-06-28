// ─────────────────────────────────────────────────────────────────────────
// O-AI Planner — unit tests (Volume 5; Volume 19 testing foundation)
// Run: node test/planner_test.js
// ─────────────────────────────────────────────────────────────────────────
const { PlannerStateMachine, PlanGraph, STATES } = require('../core/planner');

let pass = 0, fail = 0;
function ok(name, cond) { if (cond) { pass++; console.log('✓ ' + name); } else { fail++; console.log('✗ ' + name); } }

// ── PlannerStateMachine ──
const sm = new PlannerStateMachine();
ok('starts Idle', sm.state === STATES.IDLE);
ok('Idle→Planning allowed', sm.can(STATES.PLANNING));
ok('Idle→Executing illegal', !sm.can(STATES.EXECUTING));
sm.transition(STATES.PLANNING);
sm.transition(STATES.EXECUTING);
sm.transition(STATES.VERIFYING);
sm.transition(STATES.COMPLETED);
ok('full happy path reaches Completed', sm.state === STATES.COMPLETED);
ok('terminal blocks further transitions', sm.isTerminal() && !sm.can(STATES.EXECUTING));
let threw = false; try { sm.transition(STATES.PLANNING); } catch (e) { threw = true; }
ok('illegal transition throws', threw);

const sm2 = new PlannerStateMachine();
sm2.transition(STATES.PLANNING); sm2.transition(STATES.EXECUTING);
sm2.transition(STATES.RECOVERING); sm2.transition(STATES.EXECUTING);
ok('recover loop Executing→Recovering→Executing', sm2.state === STATES.EXECUTING);
ok('fail from anywhere', sm2.can(STATES.FAILED));
sm2.transition(STATES.FAILED);
ok('reached Failed', sm2.state === STATES.FAILED);

const sm3 = new PlannerStateMachine();
ok('tryTransition true on valid', sm3.tryTransition(STATES.PLANNING) === true);
ok('tryTransition false on invalid (no throw)', sm3.tryTransition(STATES.COMPLETED) === false);
ok('history tracks states', sm3.history().length >= 2);

const sm4 = new PlannerStateMachine();
sm4.transition(STATES.PLANNING); sm4.transition(STATES.WAITING); sm4.transition(STATES.EXECUTING);
ok('approval path Planning→Waiting→Executing', sm4.state === STATES.EXECUTING);

// ── PlanGraph ──
const g = new PlanGraph();
g.addNode({ id: 'a', type: 'task' }).addNode({ id: 'b', type: 'task', deps: ['a'] }).addNode({ id: 'c', type: 'verification', deps: ['b'] });
ok('topo order respects deps', JSON.stringify(g.topoOrder()) === JSON.stringify(['a', 'b', 'c']));
ok('only a is ready initially', g.readyNodes().length === 1 && g.readyNodes()[0].id === 'a');
g.markStatus('a', 'done');
ok('b becomes ready after a done', g.readyNodes().some(n => n.id === 'b'));
g.markStatus('b', 'done'); g.markStatus('c', 'done');
ok('graph complete when all done', g.isComplete());

const cyc = new PlanGraph();
cyc.addNode({ id: 'x', deps: ['y'] }).addNode({ id: 'y', deps: ['x'] });
let cycThrew = false; try { cyc.topoOrder(); } catch (e) { cycThrew = true; }
ok('cycle detected', cycThrew);

let badType = false; try { new PlanGraph().addNode({ id: 'z', type: 'bogus' }); } catch (e) { badType = true; }
ok('invalid node type rejected', badType);

const fromSteps = PlanGraph.fromSteps([
  { type: 'open', description: 'open notepad' },
  { type: 'type', description: 'type text' },
  { type: 'complete', description: 'done' },
]);
ok('fromSteps builds linear graph', fromSteps.topoOrder().length === 3);
ok('fromSteps maps complete→completion node', fromSteps.get('n2').type === 'completion');
ok('fromSteps chains deps', fromSteps.get('n1').deps[0] === 'n0');
const fg = fromSteps; fg.markStatus('n0', 'done');
ok('fromSteps readiness works', fg.readyNodes().some(n => n.id === 'n1'));

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('RESULT: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
