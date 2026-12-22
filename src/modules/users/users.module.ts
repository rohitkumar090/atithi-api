import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { TrashModule } from '../trash/trash.module.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [AuthModule, TrashModule],
  controllers: [UsersController],
  providers: [UsersService, PermissionGuard],
})
export class UsersModule {}
