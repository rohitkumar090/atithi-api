import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { TrashController } from './trash.controller.js';
import { TrashService } from './trash.service.js';

@Module({
  imports: [AuthModule],
  controllers: [TrashController],
  providers: [TrashService, PermissionGuard],
  exports: [TrashService],
})
export class TrashModule {}
