'use client';

import { ReactNode } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
  DragOverEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import type { QueueItem } from '@/lib/api';
import { hapticTick } from '@/lib/haptics';

export interface DragHandleProps {
  ref: (el: HTMLElement | null) => void;
  // dnd-kit's listeners/attributes, spread onto the grip button
  [key: string]: unknown;
}

interface SortableQueueProps {
  items: QueueItem[];
  disabled?: boolean;
  onReorder: (next: QueueItem[]) => void;
  /** Render one row; spread `handle` onto the grip so only the grip drags. */
  renderItem: (item: QueueItem, index: number, handle: DragHandleProps, dragging: boolean) => ReactNode;
}

// Touch-friendly reordering: only the grip starts a drag (it has
// touch-action: none), so the rest of the list scrolls normally with a finger.
export default function SortableQueue({ items, disabled, onReorder, renderItem }: SortableQueueProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const onDragOver = (e: DragOverEvent) => {
    if (e.over && e.active.id !== e.over.id) hapticTick('light');
  };
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const from = items.findIndex((i) => i.id === active.id);
    const to = items.findIndex((i) => i.id === over.id);
    if (from < 0 || to < 0) return;
    hapticTick('medium');
    onReorder(arrayMove(items, from, to));
  };

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={() => hapticTick('medium')} onDragOver={onDragOver} onDragEnd={onDragEnd}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy} disabled={disabled}>
        <ul className="divide-y divide-edge">
          {items.map((item, i) => (
            <SortableRow key={item.id} item={item} index={i} renderItem={renderItem} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function SortableRow({ item, index, renderItem }: {
  item: QueueItem;
  index: number;
  renderItem: SortableQueueProps['renderItem'];
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  const style: React.CSSProperties = {
    // Vertical only: a list row shouldn't wander sideways under the finger.
    transform: transform ? `translate3d(0, ${Math.round(transform.y)}px, 0)` : undefined,
    transition,
    position: 'relative',
    zIndex: isDragging ? 10 : undefined,
  };
  const handle: DragHandleProps = { ref: setActivatorNodeRef, ...attributes, ...listeners };
  return (
    <li ref={setNodeRef} style={style} className={`flex items-center gap-1 ${isDragging ? 'bg-surface-hover shadow-lg rounded-lg' : ''}`}>
      {renderItem(item, index, handle, isDragging)}
    </li>
  );
}
