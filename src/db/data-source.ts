/** DataSource for the TypeORM CLI: npm run migration:run | migration:revert | migration:show */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source-options';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

export default new DataSource(dataSourceOptions(process.env.DATABASE_URL));
