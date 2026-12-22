import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { TrashModule } from '../trash/trash.module.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';

@Module({
  imports: [AuthModule, TrashModule],
  controllers: [RolesController],
  providers: [RolesService, PermissionGuard],
})
export class RolesPermissionsModule {}
