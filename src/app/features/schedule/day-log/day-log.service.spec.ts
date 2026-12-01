import { TestBed } from '@angular/core/testing';
import {
  DAY_LOG_LS_KEY,
  DayLogService,
  layoutDayLogBlocks,
  SCHEDULE_MODE_LS_KEY,
} from './day-log.service';

describe('DayLogService', () => {
  let service: DayLogService;

  beforeEach(() => {
    localStorage.removeItem(DAY_LOG_LS_KEY);
    localStorage.removeItem(SCHEDULE_MODE_LS_KEY);
    TestBed.configureTestingModule({ providers: [DayLogService] });
    service = TestBed.inject(DayLogService);
  });

  it('should default calendarMode to dayLog and persist switches', () => {
    expect(service.calendarMode()).toBe('dayLog');
    service.setCalendarMode('taskPlan');
    expect(service.calendarMode()).toBe('taskPlan');
    expect(localStorage.getItem(SCHEDULE_MODE_LS_KEY)).toBe('taskPlan');
  });

  it('should support adding multiple blocks referencing the same taskId (1-to-many)', () => {
    const b1 = service.addBlock({
      day: '2026-12-01',
      startMin: 540,
      durationMin: 60,
      taskId: 'task-1',
      title: 'Write API',
    });
    const b2 = service.addBlock({
      day: '2026-12-01',
      startMin: 840,
      durationMin: 45,
      taskId: 'task-1',
      title: 'Write API',
    });

    expect(service.blocks().length).toBe(2);
    expect(b1.id).not.toBe(b2.id);
    expect(service.blocks().map((b) => b.taskId)).toEqual(['task-1', 'task-1']);
  });

  it('should snap and clamp startMin and durationMin on add, move, and resize', () => {
    const block = service.addBlock({
      day: '2026-12-01',
      startMin: 547,
      durationMin: 5,
      title: 'Quick sync',
    });
    expect(block.startMin).toBe(540);
    expect(block.durationMin).toBe(15);

    service.moveBlock(block.id, '2026-12-02', 1435);
    expect(service.blocks()[0].day).toBe('2026-12-02');
    expect(service.blocks()[0].startMin).toBe(1425);

    service.resizeBlock(block.id, 62);
    expect(service.blocks()[0].durationMin).toBe(60);
    expect(service.blocks()[0].startMin).toBe(1380);
  });

  it('should lay out overlapping blocks side by side', () => {
    const laidOut = layoutDayLogBlocks([
      { id: 'a', day: '2026-12-01', startMin: 600, durationMin: 60, title: 'A' },
      { id: 'b', day: '2026-12-01', startMin: 630, durationMin: 60, title: 'B' },
      { id: 'c', day: '2026-12-01', startMin: 720, durationMin: 30, title: 'C' },
    ]);

    expect(laidOut.find((x) => x.block.id === 'a')).toEqual(
      jasmine.objectContaining({ col: 0, totalCols: 2 }),
    );
    expect(laidOut.find((x) => x.block.id === 'b')).toEqual(
      jasmine.objectContaining({ col: 1, totalCols: 2 }),
    );
    expect(laidOut.find((x) => x.block.id === 'c')).toEqual(
      jasmine.objectContaining({ col: 0, totalCols: 1 }),
    );
  });
});
