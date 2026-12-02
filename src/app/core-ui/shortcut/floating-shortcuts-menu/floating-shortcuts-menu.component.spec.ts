import { ElementRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { T } from '../../../t.const';
import { FloatingShortcutsMenuComponent } from './floating-shortcuts-menu.component';

describe('FloatingShortcutsMenuComponent', () => {
  let hostEl: HTMLElement;
  let matDialogSpy: jasmine.SpyObj<MatDialog>;

  const setup = (
    keyboard: Record<string, string | null>,
  ): FloatingShortcutsMenuComponent => {
    hostEl = document.createElement('div');
    matDialogSpy = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);

    TestBed.configureTestingModule({
      providers: [
        { provide: GlobalConfigService, useValue: { cfg: signal({ keyboard }) } },
        { provide: MatDialog, useValue: matDialogSpy },
        { provide: ElementRef, useValue: new ElementRef(hostEl) },
      ],
    });
    return TestBed.runInInjectionContext(() => new FloatingShortcutsMenuComponent());
  };

  it('should return only bound curated shortcuts', () => {
    const component = setup({
      openCommandPalette: 'Ctrl+K',
      addNewTask: 'Shift+A',
      goToFocusMode: null,
      showHelp: '?',
    });

    expect(component.shortcuts()).toEqual([
      { label: T.GCF.KEYBOARD.OPEN_COMMAND_PALETTE, combo: 'Ctrl+K' },
      { label: T.GCF.KEYBOARD.ADD_NEW_TASK, combo: 'Shift+A' },
      { label: T.GCF.KEYBOARD.SHOW_HELP, combo: '?' },
    ]);
  });

  it('should toggle open state', () => {
    const component = setup({});
    expect(component.isOpen()).toBe(false);

    component.toggle();
    expect(component.isOpen()).toBe(true);

    component.toggle();
    expect(component.isOpen()).toBe(false);
  });

  it('should close when clicking outside host element', () => {
    const component = setup({});
    const outsideEl = document.createElement('div');
    const insideEl = document.createElement('button');
    hostEl.appendChild(insideEl);

    component.toggle();
    component.onDocumentClick({ target: insideEl } as unknown as MouseEvent);
    expect(component.isOpen()).toBe(true);

    component.onDocumentClick({ target: outsideEl } as unknown as MouseEvent);
    expect(component.isOpen()).toBe(false);
  });

  it('should close on Escape and stop propagation when open', () => {
    const component = setup({});
    const event = new KeyboardEvent('keydown', { key: 'Escape' });
    spyOn(event, 'stopPropagation');

    component.onEscape(event);
    expect(event.stopPropagation).not.toHaveBeenCalled();

    component.toggle();
    component.onEscape(event);
    expect(component.isOpen()).toBe(false);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it('should close menu and open full shortcuts dialog', async () => {
    const component = setup({});
    component.toggle();

    await component.openAllShortcuts();

    expect(component.isOpen()).toBe(false);
    expect(matDialogSpy.open).toHaveBeenCalledTimes(1);
  });
});
