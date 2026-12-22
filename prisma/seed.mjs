
import { randomBytes, scrypt as callbackScrypt } from 'node:crypto'
import { promisify } from 'node:util'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'
import 'dotenv/config'

const scrypt = promisify(callbackScrypt)

// --------------------------------------------------
// Environment configuration
// --------------------------------------------------

const databaseUrl = process.env.DATABASE_URL

if (!databaseUrl) {
  throw new Error('DATABASE_URL must be set before seeding')
}

const bootstrapEmail = (
  process.env.BOOTSTRAP_ADMIN_EMAIL ?? 'admin@admin.com'
).trim().toLowerCase()

const bootstrapPassword =
  process.env.BOOTSTRAP_ADMIN_PASSWORD ??
  (['development', 'test'].includes(process.env.NODE_ENV ?? '')
    ? 'password'
    : undefined)

if (!bootstrapPassword) {
  throw new Error(
    'Set BOOTSTRAP_ADMIN_PASSWORD in the local environment before seeding',
  )
}

// --------------------------------------------------
// Prisma 7 PostgreSQL adapter
// --------------------------------------------------

const adapter = new PrismaPg({
  connectionString: databaseUrl,
  max: 5,
  connectionTimeoutMillis: 60000,
  idleTimeoutMillis: 30000,
})

const prisma = new PrismaClient({ adapter })

// --------------------------------------------------
// Password hashing
// --------------------------------------------------

async function hashPassword(password) {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, 64)

  return `scrypt$${salt.toString('hex')}$${Buffer.from(hash).toString('hex')}`
}

// --------------------------------------------------
// Permission data
// --------------------------------------------------

const permissionData = [
  ['user.view', 'View users', 'Users'],
  ['user.create', 'Create users', 'Users'],
  ['user.update', 'Update users', 'Users'],
  ['user.deactivate', 'Deactivate users', 'Users'],
  ['user.assign_role', 'Assign user roles', 'Users'],
  ['user.impersonate', 'Impersonate users', 'Users'],

  ['role.view', 'View roles', 'Roles'],
  ['role.create', 'Create roles', 'Roles'],
  ['role.update', 'Update roles', 'Roles'],
  ['role.assign_permission', 'Assign role permissions', 'Roles'],
  ['permission.view', 'View permissions', 'Roles'],

  ['employee.view', 'View employee profiles', 'Employees'],
  ['employee.create', 'Create employee profiles', 'Employees'],
  ['employee.update', 'Update employee profiles', 'Employees'],
  ['employee.manage', 'Manage employee profiles', 'Employees'],
  ['employee.import', 'Import employee records', 'Employees'],

  ['organization.view', 'View organization settings', 'Organization'],
  ['organization.manage', 'Manage organization settings', 'Organization'],

  ['department.view', 'View departments', 'Master Data'],
  ['department.manage', 'Manage departments', 'Master Data'],
  ['department.assign_hod', 'Assign department heads', 'Master Data'],

  ['building.view', 'View buildings', 'Master Data'],
  ['building.manage', 'Manage buildings', 'Master Data'],
  ['building.assign_incharge', 'Assign building incharges', 'Master Data'],

  ['floor.view', 'View floors', 'Master Data'],
  ['floor.manage', 'Manage floors', 'Master Data'],
  ['floor.assign_incharge', 'Assign floor incharges', 'Master Data'],

  ['location_type.view', 'View location types', 'Master Data'],
  ['location_type.manage', 'Manage location types', 'Master Data'],

  ['location.view', 'View locations', 'Master Data'],
  ['location.manage', 'Manage locations', 'Master Data'],
  ['location.assign_incharge', 'Assign location incharges', 'Master Data'],

  ['visits.view', 'View visits', 'Visits'],
  ['user.gate-attendance.view', 'View user gate attendance', 'Visits'],
  ['visits.create', 'Create walk-in visits', 'Visits'],
  ['visits.previsit.create', 'Create pre-visit invitations', 'Visits'],
  ['visits.edit', 'Edit visits and visitor photos', 'Visits'],
  ['visits.approve', 'Approve visit requests', 'Visits'],
  ['visits.reject', 'Reject visit requests', 'Visits'],
  ['visits.checkin', 'Check in visitors', 'Visits'],
  ['visits.scan', 'Scan visitor passes', 'Visits'],
  ['visits.department.view', 'View department visitors', 'Visits'],
  ['visits.department.entry', 'Record department entry', 'Visits'],
  ['visits.department.exit', 'Record department exit', 'Visits'],
  ['visits.meeting.start', 'Start visitor meetings', 'Visits'],
  ['visits.meeting.complete', 'Complete visitor meetings', 'Visits'],
  ['visits.extension.request', 'Request time extensions', 'Visits'],
  ['visits.extension.approve', 'Approve time extensions', 'Visits'],
  ['visits.extension.reject', 'Reject time extensions', 'Visits'],
  ['visits.checkout', 'Complete main gate checkout', 'Visits'],
  ['visits.pass.print', 'Print visitor passes', 'Visits'],
  ['visits.access.request', 'Request another department access', 'Visits'],
  ['visits.access.approve', 'Approve another department access', 'Visits'],
  ['visits.override', 'Override checkout blocks', 'Visits'],

  ['audit.view', 'View audit records', 'Audit'],
  ['audit.delete', 'Delete audit records', 'Audit'],

  ['trash.view', 'View trash records', 'Trash'],
  ['trash.restore', 'Restore trash records', 'Trash'],
  ['trash.permanent-delete', 'Permanently delete trash records', 'Trash'],

  ['guard-duty.view-own', 'View own duty status', 'Guard Duty'],
  ['guard-duty.start', 'Start duty', 'Guard Duty'],
  ['guard-duty.end', 'End duty', 'Guard Duty'],
  ['guard-duty.scan-location-qr', 'Scan location QR', 'Guard Duty'],
  ['guard-duty.transfer', 'Transfer duty', 'Guard Duty'],
  ['guard-duty.takeover', 'Accept duty handover', 'Guard Duty'],
  ['guard-duty.view-history', 'View own duty history', 'Guard Duty'],
  ['guard-duty.temporary-away', 'Mark temporarily away', 'Guard Duty'],
  ['guard-duty.resume', 'Resume duty', 'Guard Duty'],

  ['guard-access.view', 'View guard access configuration', 'Guard Access'],
  ['guard-access.manage', 'Manage guard access configuration', 'Guard Access'],
  ['guard-access.assign-profile', 'Assign guard access profile', 'Guard Access'],
  ['guard-access.assign-locations', 'Assign eligible gate locations', 'Guard Access'],
  ['guard-access.manage-temporary-access', 'Manage temporary gate access', 'Guard Access'],

  ['location-qr.view', 'View location QR', 'Location QR'],
  ['location-qr.generate', 'Generate location QR', 'Location QR'],
  ['location-qr.regenerate', 'Regenerate location QR', 'Location QR'],
  ['location-qr.revoke', 'Revoke location QR', 'Location QR'],
  ['location-qr.print', 'Print or download location QR', 'Location QR'],

  ['guard-duty.view-all', 'View all duty sessions', 'Guard Duty Admin'],
  ['guard-duty.view-coverage', 'View gate duty coverage', 'Guard Duty Admin'],
  ['guard-duty.manage-sessions', 'Manage duty sessions', 'Guard Duty Admin'],
  ['guard-duty.revoke-session', 'Revoke duty session', 'Guard Duty Admin'],
  ['guard-duty.manage-handover', 'Manage duty handover', 'Guard Duty Admin'],
  ['guard-duty.view-audit', 'View guard duty audit', 'Guard Duty Admin'],

  ['visits.main-gate.view-all', 'View all organisation visits at the main gate', 'Visits'],
  ['visits.main-gate.create', 'Create main gate walk-in requests', 'Visits'],
  ['visits.main-gate.checkin', 'Main gate check-in', 'Visits'],
  ['visits.main-gate.checkout', 'Main gate final checkout', 'Visits'],
  ['visits.main-gate.scan', 'Scan visitor passes at the main gate', 'Visits'],
  ['visits.department.scan', 'Scan visitor passes at a department gate', 'Visits'],
  ['visits.department.overstay', 'Manage department overstay', 'Visits'],
  ['visits.multigate.view', 'Operate at main gate and department gates', 'Visits'],

  ['database_backup.view', 'View database backups', 'Database Backup'],
  ['database_backup.create', 'Create database backups', 'Database Backup'],
  ['database_backup.download', 'Download database backups', 'Database Backup'],
  ['database_backup.verify', 'Verify database backup integrity', 'Database Backup'],
  ['database_backup.delete', 'Delete database backups', 'Database Backup'],
  ['database_backup.schedule.view', 'View backup schedules', 'Database Backup'],
  ['database_backup.schedule.create', 'Create backup schedules', 'Database Backup'],
  ['database_backup.schedule.update', 'Update backup schedules', 'Database Backup'],
  ['database_backup.schedule.delete', 'Delete backup schedules', 'Database Backup'],
  ['database_backup.restore.view', 'View restore options', 'Database Backup'],
  ['database_backup.restore.execute', 'Execute database restore', 'Database Backup'],
  ['database_backup.storage.view', 'View backup storage usage', 'Database Backup'],
  ['database_backup.retention.view', 'View backup retention policy', 'Database Backup'],
  ['database_backup.retention.update', 'Update backup retention policy', 'Database Backup'],
]

// --------------------------------------------------
// System roles
// --------------------------------------------------

const roleData = [
  {
    code: 'SUPER_ADMIN',
    name: 'Super Admin',
    description: 'Protected bootstrap administrator role',
  },
  {
    code: 'HOD',
    name: 'HOD',
    description: 'Department head and approver',
  },
  {
    code: 'EMPLOYEE',
    name: 'Employee',
    description: 'Internal employee and visit host',
  },
  {
    code: 'MAIN_GATE_GUARD',
    name: 'Main Gate Guard',
    description: 'Works at main entry and exit gates',
  },
  {
    code: 'DEPARTMENT_GATE_GUARD',
    name: 'Department Gate Guard',
    description: 'Works at department gates and manages department entry and exit',
  },
  {
    code: 'MULTI_GATE_GUARD',
    name: 'Multi-Gate Guard',
    description: 'Works at allowed main gates and department gates depending on the active duty location',
  },
]

const RETIRED_ROLES = [
  'ORG_ADMIN',
  'STORE_OFFICER',
  'AUDITOR',
  'DEPARTMENT_GUARD',
]

// --------------------------------------------------
// Guard permissions
// --------------------------------------------------

const GUARD_DUTY_PERMISSIONS = [
  'guard-duty.view-own',
  'guard-duty.start',
  'guard-duty.end',
  'guard-duty.scan-location-qr',
  'guard-duty.transfer',
  'guard-duty.takeover',
  'guard-duty.view-history',
  'guard-duty.temporary-away',
  'guard-duty.resume',
]

const MAIN_GATE_GUARD_PERMISSIONS = [
  'employee.view',
  'location.view',
  'visits.view',
  'visits.create',
  'user.gate-attendance.view',
  'visits.checkin',
  'visits.scan',
  'visits.checkout',
  'visits.pass.print',
  'visits.extension.request',
  'visits.access.request',
  'visits.extension.approve',
  'visits.extension.reject',
  'visits.main-gate.view-all',
  'visits.main-gate.create',
  'visits.main-gate.checkin',
  'visits.main-gate.checkout',
  'visits.main-gate.scan',
  ...GUARD_DUTY_PERMISSIONS,
]

const DEPARTMENT_GATE_GUARD_PERMISSIONS = [
  'employee.view',
  'department.view',
  'location.view',
  'visits.view',
  'visits.department.view',
  'visits.department.entry',
  'visits.department.exit',
  'visits.department.scan',
  'visits.department.overstay',
  'visits.scan',
  'visits.pass.print',
  'visits.extension.approve',
  'visits.extension.reject',
  ...GUARD_DUTY_PERMISSIONS,
]

// --------------------------------------------------
// Location types
// --------------------------------------------------

const locationTypeData = [
  ['MAIN_GATE', 'Main Gate'],
  ['DEPARTMENT_GATE', 'Department Gate'],
  ['OFFICE', 'Office'],
  ['LAB', 'Laboratory'],
  ['STORE', 'Store'],
  ['HOSTEL', 'Hostel'],
  ['GUEST_HOUSE', 'Guest House'],
]

// --------------------------------------------------
// Main seeding process
// --------------------------------------------------

try {
  // Verify database connection before seeding.
  await prisma.$connect()
  await prisma.$queryRaw`SELECT 1`

  console.log('PostgreSQL connection verified for seeding')

  // 1. Organization
  const organization = await prisma.organization.upsert({
    where: { code: 'ATITHI' },
    create: {
      code: 'ATITHI',
      name: process.env.ORGANIZATION_NAME ?? 'Atithi',
      timezone: process.env.CAMPUS_TIMEZONE ?? 'Asia/Kolkata',
    },
    update: {
      name: process.env.ORGANIZATION_NAME ?? 'Atithi',
    },
  })

  // 2. Location types
  for (const [code, name] of locationTypeData) {
  await prisma.locationType.upsert({
    where: {
      organizationId_code: {
        organizationId: organization.id,
        code,
      },
    },
    create: {
      organizationId: organization.id,
      code,
      name,
      isSystem: true,
    },
    update: {
      name,
      isSystem: true,
      isActive: true,
    },
  })
}

console.log('Location types seeded successfully')

  // 3. Permissions
const permissions = []

for (const [code, name, module] of permissionData) {
  const permission = await prisma.permission.upsert({
    where: { code },
    create: { code, name, module },
    update: { name, module },
  })

  permissions.push(permission)
}

console.log(`Permissions seeded successfully: ${permissions.length}`)

  // 4. Roles
  const roles = new Map()

  for (const data of roleData) {
    const role = await prisma.role.upsert({
      where: {
        organizationId_code: {
          organizationId: organization.id,
          code: data.code,
        },
      },
      create: {
        organizationId: organization.id,
        ...data,
        isSystemRole: true,
      },
      update: {
        name: data.name,
        description: data.description,
        isSystemRole: true,
        isActive: true,
      },
    })

    roles.set(data.code, role)
  }

  // 5. Migrate old Department Guard assignments.
  const departmentGateRole = roles.get('DEPARTMENT_GATE_GUARD')

  const retiredRoles = await prisma.role.findMany({
    where: {
      organizationId: organization.id,
      code: { in: RETIRED_ROLES },
    },
  })

  const oldDepartmentGuard = retiredRoles.find(
    (role) => role.code === 'DEPARTMENT_GUARD',
  )

  if (oldDepartmentGuard) {
    const legacy = await prisma.userRoleAssignment.findMany({
      where: { roleId: oldDepartmentGuard.id },
    })

    for (const assignment of legacy) {
      await prisma.userRoleAssignment.upsert({
        where: {
          userId_roleId_scopeKey: {
            userId: assignment.userId,
            roleId: departmentGateRole.id,
            scopeKey: assignment.scopeKey,
          },
        },
        create: {
          userId: assignment.userId,
          roleId: departmentGateRole.id,
          assignedBy: assignment.assignedBy,
          scopeType: assignment.scopeType,
          scopeKey: assignment.scopeKey,
          departmentId: assignment.departmentId,
          locationId: assignment.locationId,
          isActive: assignment.isActive,
        },
        update: {
          isActive: assignment.isActive,
        },
      })
    }
  }

  // Remove retired roles and their assignments.
  const retiredIds = retiredRoles.map((role) => role.id)

  if (retiredIds.length) {
    await prisma.rolePermission.deleteMany({
      where: { roleId: { in: retiredIds } },
    })

    await prisma.userRoleAssignment.deleteMany({
      where: { roleId: { in: retiredIds } },
    })

    await prisma.role.deleteMany({
      where: { id: { in: retiredIds } },
    })
  }

  // 6. Role-permission mappings
  const allCodes = permissionData.map(([code]) => code)

  const mappings = {
    SUPER_ADMIN: allCodes,

    EMPLOYEE: [
      'employee.view',
      'visits.view',
      'visits.approve',
      'visits.reject',
      'visits.previsit.create',
      'visits.scan',
      'visits.meeting.start',
      'visits.meeting.complete',
      'visits.extension.request',
      'visits.access.request',
      'visits.pass.print',
    ],

    HOD: [
      'employee.view',
      'department.view',
      'location.view',
      'visits.view',
      'visits.department.view',
      'visits.scan',
      'visits.extension.request',
      'visits.access.request',
      'visits.access.approve',
      'visits.extension.approve',
      'visits.extension.reject',
      'visits.approve',
      'visits.reject',
      'visits.pass.print',
    ],

    MAIN_GATE_GUARD: MAIN_GATE_GUARD_PERMISSIONS,

    DEPARTMENT_GATE_GUARD: DEPARTMENT_GATE_GUARD_PERMISSIONS,

    MULTI_GATE_GUARD: [
      ...new Set([
        ...MAIN_GATE_GUARD_PERMISSIONS,
        ...DEPARTMENT_GATE_GUARD_PERMISSIONS,
        'visits.multigate.view',
      ]),
    ],
  }

  for (const [roleCode, permissionCodes] of Object.entries(mappings)) {
    const role = roles.get(roleCode)

    if (!role) {
      throw new Error(`System role not found: ${roleCode}`)
    }

    const rolePermissions = permissions.filter((permission) =>
      permissionCodes.includes(permission.code),
    )

    await prisma.rolePermission.createMany({
      data: rolePermissions.map((permission) => ({
        roleId: role.id,
        permissionId: permission.id,
      })),
      skipDuplicates: true,
    })

    const existing = await prisma.rolePermission.findMany({
      where: { roleId: role.id },
      select: { permissionId: true },
    })

    const expected = new Set(
      rolePermissions.map((permission) => permission.id),
    )

    const obsolete = existing.filter(
      (permission) => !expected.has(permission.permissionId),
    )

    if (obsolete.length) {
      await prisma.rolePermission.deleteMany({
        where: {
          roleId: role.id,
          permissionId: {
            in: obsolete.map((permission) => permission.permissionId),
          },
        },
      })
    }
  }

  // 7. Super Admin account
  const existingAdmin = await prisma.user.findUnique({
    where: { emailNormalized: bootstrapEmail },
  })

  const passwordHash = existingAdmin
    ? undefined
    : await hashPassword(bootstrapPassword)

  const admin = await prisma.user.upsert({
    where: { emailNormalized: bootstrapEmail },
    create: {
      organizationId: organization.id,
      email: bootstrapEmail,
      emailNormalized: bootstrapEmail,
      fullName: 'Super Admin',
      passwordHash,
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
    update: {
      fullName: 'Super Admin',
      status: 'ACTIVE',
      mustChangePassword: false,
      emailVerifiedAt: new Date(),
    },
  })

  // 8. Assign Super Admin role
  await prisma.userRoleAssignment.upsert({
    where: {
      userId_roleId_scopeKey: {
        userId: admin.id,
        roleId: roles.get('SUPER_ADMIN').id,
        scopeKey: 'GLOBAL',
      },
    },
    create: {
      userId: admin.id,
      roleId: roles.get('SUPER_ADMIN').id,
      scopeType: 'GLOBAL',
      scopeKey: 'GLOBAL',
    },
    update: {
      isActive: true,
    },
  })

  console.log(
    `Seed complete: ${roleData.length} system roles, ${permissions.length} permissions, admin ${bootstrapEmail}`,
  )
} catch (error) {
  console.error('Database seeding failed:', error)
  process.exitCode = 1
} finally {
  // Always close the database connection.
  await prisma.$disconnect()
}
