import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildOnce, entryChunk } from './support.mts';
const modules = ['messageTime','transcript'].map(name=>fileURLToPath(new URL(`../src/lib/${name}.ts`,import.meta.url)));
const bundle=await buildOnce({configFile:false,logLevel:'silent',plugins:[{name:'message-time-test',resolveId:id=>id.endsWith('virtual:message-time-test')?'\0message-time-test':undefined,load:id=>id==='\0message-time-test'?modules.map(path=>`export * from ${JSON.stringify(path)};`).join('\n'):undefined}],build:{ssr:'virtual:message-time-test',write:false},ssr:{noExternal:true}});
const entry=entryChunk(bundle);assert.ok(entry);
const {dayLabel,buildEntries}=await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString('base64')}`);

// Local wall-clock times, so the cases hold in any time zone the tests run in.
const now=new Date(2026,10,28,0,20);
const local=(month,day,hour,minute)=>new Date(2026,month,day,hour,minute);
const bot={slug:'alpha',name:'Alpha',mainThreadId:'a',workspaceRoot:'/alpha'};
const say=(id,ordinal,date)=>({id,type:'assistant_message',threadId:'a',runId:'run',ordinal,text:id,startedAt:date.toISOString(),updatedAt:date.toISOString(),status:'completed'});
const day=e=>`${e.kind}:${new Date(e.at).getDate()}`;

test('the day divider says today, yesterday, or the date, with the year only for another year',()=>{
 assert.equal(dayLabel(local(10,28,0,5),now),'Today');
 assert.equal(dayLabel(local(10,27,23,55),now),'Yesterday');
 // The year as this machine's locale writes it (digits and calendar vary).
 const year=date=>new Intl.DateTimeFormat([],{year:'numeric'}).formatToParts(date).find(p=>p.type==='year').value;
 assert.ok(!dayLabel(local(10,26,23,55),now).includes(year(now)));
 assert.ok(dayLabel(new Date(2025,10,3,12,0),now).includes(year(new Date(2025,10,3,12,0))));
});

test('a divider opens each new local day, and a long gap on the same day adds none',()=>{
 const items=[say('late',1,local(10,27,23,50)),say('midnight',2,local(10,28,0,10)),say('morning',3,local(10,28,9,0))];
 const ctx={bot,botsByThread:new Map([['a',bot]]),tasks:[],requests:{}};
 assert.deepEqual(buildEntries(items,ctx).map(e=>e.kind==='date'?day(e):e.id),['date:27','late','date:28','midnight','morning']);
});

test('a voice call lands under its own day, not the next day\'s divider',()=>{
 const items=[say('yesterday',1,local(10,27,18,0)),say('today',2,local(10,28,9,0))];
 const ctx={bot,botsByThread:new Map([['a',bot]]),tasks:[],requests:{},voiceCalls:[{at:local(10,28,8,0).toISOString(),seconds:15},{at:local(10,27,20,0).toISOString(),seconds:15}]};
 assert.deepEqual(buildEntries(items,ctx).map(e=>e.kind==='date'||e.kind==='voice-call'?day(e):e.id),['date:27','yesterday','voice-call:27','date:28','voice-call:28','today']);
});

test('a routine report on a day with no messages opens that day',()=>{
 const items=[say('yesterday',1,local(10,27,18,0))];
 const report={id:'r1',at:local(10,28,8,0).toISOString(),title:'Digest',summary:'Done',threadId:null,state:'finished',bot:'alpha'};
 const ctx={bot,botsByThread:new Map([['a',bot]]),tasks:[],requests:{},routineReports:[report]};
 assert.deepEqual(buildEntries(items,ctx).map(e=>e.kind==='date'||e.kind==='routine-report'?day(e):e.id),['date:27','yesterday','date:28','routine-report:28']);
});

test('a dated event before the first bubble opens the day at the event', () => {
  const message = say('morning', 1, local(10, 28, 9, 0));
  const call = { at: local(10, 28, 8, 0).toISOString(), seconds: 15 };
  const ctx = { bot, botsByThread: new Map([['a', bot]]), tasks: [], requests: {}, voiceCalls: [call] };
  const entries = buildEntries([message], ctx);
  assert.deepEqual(entries.map((entry) => entry.kind), ['date', 'voice-call', 'bot']);
  assert.equal(entries[0].at, call.at);
});

test('a call follows the actual instant across ISO offsets', () => {
  const message = { ...say('earlier', 1, new Date('2026-11-28T00:00:00Z')), startedAt: '2026-11-28T01:00:00+01:00' };
  const call = { at: '2026-11-28T00:05:00Z', seconds: 15 };
  const ctx = { bot, botsByThread: new Map([['a', bot]]), tasks: [], requests: {}, voiceCalls: [call] };
  assert.deepEqual(buildEntries([message], ctx).filter((entry) => entry.kind !== 'date').map((entry) => entry.kind), ['bot', 'voice-call']);
});

test('the day divider and earlier events appear before the session markers for a message', () => {
  const later = { ...say('fresh', 2, local(10, 28, 9, 0)), type: 'user_message', messageId: 'fresh', freshContext: true };
  const earlier = say('earlier', 1, local(10, 27, 18, 0));
  const call = { at: local(10, 28, 8, 0).toISOString(), seconds: 15 };
  const ctx = {
    bot, botsByThread: new Map([['a', bot]]), tasks: [], requests: {}, voiceCalls: [call],
    modelSwitches: new Map([['fresh', 'New model']]),
  };
  assert.deepEqual(buildEntries([later, earlier], ctx).map((entry) => entry.kind), [
    'date', 'bot', 'date', 'voice-call', 'model-switch', 'model-switch', 'user',
  ]);
});
