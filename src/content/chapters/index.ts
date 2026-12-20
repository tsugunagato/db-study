import type { Chapter } from '@/types/domain';
import { ch1Storage } from './ch1-storage';
import { ch2Indexes } from './ch2-indexes';
import { ch3Mvcc } from './ch3-mvcc';
import { ch4PartitionBulk } from './ch4-partition-bulk';
import { ch5Ops } from './ch5-ops';

export const CHAPTERS: Chapter[] = [
  ch1Storage,
  ch2Indexes,
  ch3Mvcc,
  ch4PartitionBulk,
  ch5Ops,
];

export function getChapterById(id: string): Chapter | undefined {
  return CHAPTERS.find((chapter) => chapter.id === id);
}
