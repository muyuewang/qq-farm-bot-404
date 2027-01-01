const test = require('node:test');
const assert = require('node:assert/strict');

const { loadProto, types } = require('../dist/utils/proto');
const model = require('../dist/services/restaurant/model');

function makeSampleTrustCheckRaw(overrides = {}) {
    return {
        check_id: 0,
        started_at: 0,
        deadline_at: 0,
        sender_option: 0,
        receiver_option: 0,
        by_timeout: false,
        next_action: 1,
        has_unread_result: false,
        cost_item: { id: 1034, count: 500 },
        outcomes: [
            { sender_option: 1, receiver_option: 1, result: { sender_win: 1200, sender_lose: 0, receiver_win: 800, receiver_lose: 0 } },
            { sender_option: 1, receiver_option: 2, result: { sender_win: 0, sender_lose: 300, receiver_win: 0, receiver_lose: 400 } },
            { sender_option: 2, receiver_option: 1, result: { sender_win: 2400, sender_lose: 0, receiver_win: 0, receiver_lose: 1000 } },
            { sender_option: 2, receiver_option: 2, result: { sender_win: 0, sender_lose: 1500, receiver_win: 900, receiver_lose: 0 } },
        ],
        ...overrides,
    };
}

test('protobuf: Staff / Employment / EmploymentRecord 的 trust_checks 按 repeated TrustCheck 往返编解码且后续字段无错位', async () => {
    await loadProto();

    const EmployOverviewResp = types.RestaurantGetEmployOverviewResponse;
    const RecordsResp = types.RestaurantGetEmploymentRecordsResponse;
    assert.ok(EmployOverviewResp, '应注册 RestaurantGetEmployOverviewResponse');
    assert.ok(RecordsResp, '应注册 RestaurantGetEmploymentRecordsResponse');

    assert.equal(types.RestaurantStaff.fields.trust_checks.type, 'TrustCheck');
    assert.equal(types.RestaurantStaff.fields.trust_checks.id, 8);
    assert.equal(types.RestaurantEmployment.fields.trust_checks.type, 'TrustCheck');
    assert.equal(types.RestaurantEmployment.fields.trust_checks.id, 12);
    assert.equal(types.RestaurantEmploymentRecord.fields.trust_checks.type, 'TrustCheck');
    assert.equal(types.RestaurantEmploymentRecord.fields.trust_checks.id, 13);

    const previewRaw = makeSampleTrustCheckRaw();
    const settledRaw = makeSampleTrustCheckRaw({
        check_id: 98765,
        started_at: 1700000000,
        deadline_at: 1700003600,
        sender_option: 2,
        receiver_option: 1,
        next_action: 3,
        has_unread_result: true,
        result: { sender_win: 2400, sender_lose: 0, receiver_win: 0, receiver_lose: 1000 },
    });

    const overviewBytes = EmployOverviewResp.encode(EmployOverviewResp.fromObject({
        employer_state: {
            max_staffs: 6,
            staffs: [{
                staff_id: 7001,
                profile: { gid: 10001, name: '小厨师', source: 2 },
                job: 1,
                end_at: 1700010000,
                can_change_job: true,
                cfg_id: 101,
                trust_checks: [settledRaw],
                employment_id: 88001,
            }],
        },
        employee_state: {
            hire_state: 1,
            active: [{
                employment_id: 99001,
                profile: { gid: 20002, name: '老板娘', source: 2 },
                shop: { name: '好味道餐厅', level: 25 },
                start_at: 1700000000,
                end_at: 1700021600,
                expect_wage: 5000,
                actual_wage: 3200,
                status: 1,
                work_sec: 7200,
                reason: 0,
                trust_checks: [previewRaw],
                job: 2,
                settled_wage: 12345,
            }],
        },
    })).finish();

    const overviewDecoded = EmployOverviewResp.decode(overviewBytes);
    const staff = overviewDecoded.employer_state.staffs[0];
    assert.equal(Number(staff.employment_id), 88001, 'Staff 后续字段 employment_id 不应错位');
    assert.equal(staff.trust_checks.length, 1);
    assert.equal(Number(staff.trust_checks[0].check_id), 98765);
    assert.equal(Number(staff.trust_checks[0].result.sender_win), 2400);
    assert.equal(Number(staff.trust_checks[0].result.receiver_lose), 1000);

    const emp = overviewDecoded.employee_state.active[0];
    assert.equal(Number(emp.job), 2, 'Employment 后续字段 job 不应错位');
    assert.equal(Number(emp.settled_wage), 12345, 'Employment 后续字段 settled_wage 不应错位');
    assert.equal(emp.trust_checks.length, 1);
    assert.equal(Number(emp.trust_checks[0].check_id), 0);
    assert.equal(Number(emp.trust_checks[0].next_action), 1);
    assert.equal(Number(emp.trust_checks[0].cost_item.id), 1034);
    assert.equal(Number(emp.trust_checks[0].cost_item.count), 500);
    assert.equal(emp.trust_checks[0].outcomes.length, 4);
    assert.equal(Number(emp.trust_checks[0].outcomes[0].result.sender_win), 1200);
    assert.equal(Number(emp.trust_checks[0].outcomes[1].result.sender_lose), 300);
    assert.equal(Number(emp.trust_checks[0].outcomes[2].result.sender_win), 2400);
    assert.equal(Number(emp.trust_checks[0].outcomes[3].result.sender_lose), 1500);

    // 验证 EmploymentRecord 后续字段 claimable_rewards(14) 与 claimed_at(15)
    const recordsBytes = RecordsResp.encode(RecordsResp.fromObject({
        records: [{
            employment_id: 77001,
            profile: { gid: 30003, name: '前雇主', source: 2 },
            job: 3,
            base_wage: 4000,
            trust_checks: [settledRaw],
            claimable_rewards: [{ id: 1034, count: 6400 }],
            claimed_at: 1700050000,
        }],
    })).finish();
    const recordsDecoded = RecordsResp.decode(recordsBytes);
    const rec = recordsDecoded.records[0];
    assert.equal(rec.trust_checks.length, 1);
    assert.equal(Number(rec.trust_checks[0].check_id), 98765);
    assert.equal(rec.claimable_rewards.length, 1, 'EmploymentRecord 后续字段 claimable_rewards 不应错位');
    assert.equal(Number(rec.claimable_rewards[0].count), 6400);
    assert.equal(Number(rec.claimed_at), 1700050000, 'EmploymentRecord 后续字段 claimed_at 不应错位');
});

test('model: mapEmployment / mapEmployee / mapEmploymentRecords 完整保留 trustChecks 的 outcomes[].result、result 与 costItem', () => {
    const rawPreview = makeSampleTrustCheckRaw();
    const rawSettled = makeSampleTrustCheckRaw({
        check_id: 5566,
        sender_option: 1,
        receiver_option: 2,
        next_action: 3,
        has_unread_result: true,
        result: { sender_win: 0, sender_lose: 300, receiver_win: 0, receiver_lose: 400 },
    });

    const mappedEmp = model.mapEmployment({
        employment_id: 99001,
        profile: { gid: 20002, name: '老板娘' },
        shop: { name: '好味道餐厅', level: 25 },
        job: 2,
        expect_wage: 5000,
        actual_wage: 3200,
        settled_wage: 12345,
        trust_checks: [rawPreview],
    });
    assert.equal(mappedEmp.trustChecks.length, 1);
    const preview = mappedEmp.trustChecks[0];
    assert.equal(preview.checkId, '0');
    assert.equal(preview.nextAction, 1);
    assert.equal(preview.result, null);
    assert.equal(preview.costItem.itemId, 1034);
    assert.equal(preview.costItem.amount, 500);
    assert.equal(preview.outcomes.length, 4);
    assert.deepEqual(preview.outcomes[0], {
        senderOption: 1,
        receiverOption: 1,
        result: { senderWin: 1200, senderLose: 0, receiverWin: 800, receiverLose: 0 },
    });
    assert.deepEqual(preview.outcomes[3], {
        senderOption: 2,
        receiverOption: 2,
        result: { senderWin: 0, senderLose: 1500, receiverWin: 900, receiverLose: 0 },
    });

    const mappedStaff = model.mapEmployee({
        staff_id: 7001,
        employment_id: 88001,
        profile: { gid: 10001, name: '小厨师', source: 2 },
        job: 1,
        trust_checks: [rawSettled],
    });
    assert.equal(mappedStaff.trustChecks.length, 1);
    assert.equal(mappedStaff.trustChecks[0].checkId, '5566');
    assert.deepEqual(mappedStaff.trustChecks[0].result, {
        senderWin: 0,
        senderLose: 300,
        receiverWin: 0,
        receiverLose: 400,
    });

    const mappedRecords = model.mapEmploymentRecords({
        records: [{
            employment_id: 77001,
            profile: { gid: 30003, name: '前雇主', source: 2 },
            job: 3,
            trust_checks: [rawSettled],
            claimable_rewards: [{ id: 1034, count: 6400 }],
            claimed_at: 1700050000,
        }],
    });
    assert.equal(mappedRecords[0].trustChecks.length, 1);
    assert.equal(mappedRecords[0].trustChecks[0].result.senderLose, 300);
});
