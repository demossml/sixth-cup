import { z } from 'zod'
import { pagingSchema } from './documents'

/**
 * Evotor Cloud directory contracts.
 * Sources:
 * - https://developer.evotor.ru/docs/rest_stores.html
 * - https://developer.evotor.ru/docs/rest_employees.html
 * - https://developer.evotor.ru/docs/rest_smart_terminals.html
 */
export const shopSchema = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string().optional(),
  user_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
}).passthrough()
export type Shop = z.infer<typeof shopSchema>

export const shopsResponseSchema = z.object({
  items: z.array(shopSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type ShopsResponse = z.infer<typeof shopsResponseSchema>

export const employeeSchema = z.object({
  id: z.string(),
  name: z.string(),
  last_name: z.string().optional(),
  patronymic_name: z.string().optional(),
  position: z.string().optional(),
  phone: z.number().optional(),
  stores: z.array(z.string()),
  role: z.enum(['ADMIN', 'CASHIER', 'MANUAL']),
  role_id: z.string(),
  user_id: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
}).passthrough()
export type Employee = z.infer<typeof employeeSchema>

export const employeesResponseSchema = z.object({
  items: z.array(employeeSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type EmployeesResponse = z.infer<typeof employeesResponseSchema>

const locationSchema = z.object({
  lng: z.number().finite(),
  lat: z.number().finite(),
}).passthrough()

export const deviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  store_id: z.string(),
  inn: z.string().optional(),
  timezone_offset: z.number().optional(),
  imei: z.string().optional(),
  firmware_version: z.string().optional(),
  location: locationSchema.optional(),
  user_id: z.string(),
  serial_number: z.string().optional(),
  device_model: z.string().optional(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
}).passthrough()
export type Device = z.infer<typeof deviceSchema>

export const devicesResponseSchema = z.object({
  items: z.array(deviceSchema),
  paging: pagingSchema.optional(),
}).passthrough()
export type DevicesResponse = z.infer<typeof devicesResponseSchema>
