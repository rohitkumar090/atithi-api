import { Module } from '@nestjs/common';
import { PermissionGuard } from '../../common/permission.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { GuardDutyModule } from '../guard-duty/guard-duty.module.js';
import { TrashModule } from '../trash/trash.module.js';
import { MasterDataController } from './master-data.controller.js';
import { MasterDataService } from './master-data.service.js';

@Module({
  imports: [AuthModule, TrashModule, GuardDutyModule],
  controllers: [MasterDataController],
  providers: [MasterDataService, PermissionGuard],
})
export class MasterDataModule {}
