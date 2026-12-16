import assert from 'node:assert/strict';
import { test } from 'node:test';
import { estimatePeriod, overtimeHours, leaveDeductions, readTransferEstimate } from '../transfer-estimate.mjs';

const window = estimatePeriod(Date.parse('2026-12-15T16:01Z'));
test('uses the same China calendar day two months ago and clamps at month end', () => {
  assert.deepEqual(window, { start: '2026-10-16', end: '2026-12-16', monthStart: '2026-12-01', monthEnd: '2026-12-31' });
  assert.equal(estimatePeriod(Date.parse('2024-04-30')).start, '2024-02-29');
  assert.equal(estimatePeriod(Date.parse('2026-01-31')).start, '2025-11-30');
});

test('rounds each workday down from 18:30 and ignores the next day', () => {
  for (const [time, hours] of [['18:01',0],['18:59:59',0],['19:00',0.5],['19:29',0.5],['19:30',1]]) {
    assert.equal(overtimeHours('2026-12-16', ['08:26', time, '2026-12-17 21:00']), hours);
  }
});
test('weekends and Chinese holidays use first and last punches, even if unsorted', () => {
  for (const date of ['2026-12-12','2026-12-13','2026-10-01']) {
    assert.equal(overtimeHours(date, ['17:15','12:05','09:05','16:00']), 8);
    assert.equal(overtimeHours(date, ['12:30:02','13:00:01']), 0);
    assert.equal(overtimeHours(date, ['22:00']), 0);
    assert.equal(overtimeHours(date, []), 0);
  }
});
const form = (day, status, extra = {}) => ({
  type: '调休假Transfer Leave', start: day+' 09:00', end: day+' 18:00', status, leaveHours: '8', leaveUnit:'H', ...extra,
});
test('only approved A02 in the window and pending A02 in the entire current month count', async () => {
  assert.deepEqual(await leaveDeductions([
    form('2026-10-15','COMPLETED'), form(window.start,'COMPLETED'), form(window.end,'COMPLETED'),
    form('2026-12-17','COMPLETED'), form('2026-11-30','ACTIVE'), form('2026-12-31','ACTIVE'),
    form('2026-12-01','COMPLETING',{ type:'其他名称', leaveCode:'A02', leaveHours:0.5 }),
    form(window.end,'CANCEL'), form(window.end,'REJECT'), form(window.end,'COMPLETED',{leaveCode:'J01'}),
    form(window.end,'COMPLETED',{type:'法定年假'}),
  ],window),{approved:16,pending:8.5});
  const missing = form(window.start, 'COMPLETED', {leaveHours:undefined, processId:'A'});
  await assert.rejects(leaveDeductions([missing],window,async()=>({ok:true,data:{}})), /小时数/);
  assert.deepEqual(await leaveDeductions([missing],window,async cmd=>{
    assert.equal(cmd.processId,'A');
    return {ok:true,data:{LeaveHours:2,LeaveUnit:'H'}};
  }), {approved:2,pending:0});
});
test('reads official hours and additional weekend punches, rejects a partial sheet', async () => {
  const period = {...window,start:'2026-12-11',end:'2026-12-12'};
  const request = async cmd => {
    switch (cmd.op) {
      case 'punch-sheet': return {ok:true,data:[{CALENDARDATE:period.start,TimeTo:'19:29'},{CALENDARDATE:period.end,TimeTo:''}]};
      case 'daily-punches': return {ok:true,data:['2026-12-12 18:59:00','2026-12-12 09:00:00']};
      case 'form-types': return {ok:true,data:[{Type:'PROCESSLEAVEFORM'}]};
      case 'form-heads':
        assert.deepEqual(cmd.period,{start:period.start,end:period.monthEnd});
        return {ok:true,data:{count:1,detail:[{formType:'PROCESSLEAVEFORM',formDetail:{
          ProcessId:'P',LeaveCode:'A02',LeaveName:'调休',StartDate:period.start,EndDate:period.start,
          StartTime:'09:00',EndTime:'18:00',LeaveHours:8,LeaveUnit:'H',ApproveState:'COMPLETED',
        }}]}};
      default: assert.fail(cmd.op);
    }
  };
  assert.deepEqual(await readTransferEstimate(request,period),{earned:10,approved:8,pending:0,available:2});
  await assert.rejects(readTransferEstimate(cmd=>cmd.op==='punch-sheet'?{ok:true,data:[]}:request(cmd),period),/未读齐/);
});
