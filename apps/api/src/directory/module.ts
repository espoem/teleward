import type pg from 'pg';
import type { DirectoryReads } from './application/ports.js';
import { DirectoryRepository } from './infrastructure/directory-repository.js';

export const createDirectoryModule = (pool: Pick<pg.Pool, 'query'>): DirectoryReads => new DirectoryRepository(pool);
