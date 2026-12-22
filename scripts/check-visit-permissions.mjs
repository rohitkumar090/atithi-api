import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'
import 'dotenv/config'

const url = `postgresql://${encodeURIComponent(process.env.DB_USERNAME)}:${encodeURIComponent(process.env.DB_PASSWORD)}@${process.env.DB_HOST}:${process.env.DB_PORT ?? 5432}/${encodeURIComponent(process.env.DB_DATABASE)}?schema=public`
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) })

const visits = await prisma.permission.findMany({
  where: { code: { startsWith: 'visits.' } },
  orderBy: { code: 'asc' },
})
const roles = await prisma.role.findMany({
  where: { code: { in: ['SUPER_ADMIN', 'ORG_ADMIN', 'EMPLOYEE', 'HOD', 'MAIN_GATE_GUARD', 'DEPARTMENT_GUARD', 'AUDITOR'] } },
  select: {
    code: true,
    permissions: { select: { permission: { select: { code: true } } } },
  },
  orderBy: { code: 'asc' },
})

console.log(`visit permissions in catalogue: ${visits.length}`)
for (const role of roles) {
  const granted = role.permissions
    .map((row) => row.permission.code)
    .filter((code) => code.startsWith('visits.'))
  console.log(`${role.code}: ${granted.length}/${visits.length}`, granted.sort().join(', '))
}

const superAdminMissing = visits.filter(
  (permission) =>
    !roles
      .find((role) => role.code === 'SUPER_ADMIN')
      ?.permissions.some((row) => row.permission.code === permission.code),
)
console.log('SUPER_ADMIN missing:', superAdminMissing.map((permission) => permission.code))

await prisma.$disconnect()
