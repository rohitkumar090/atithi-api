import { IsIn, IsOptional, Matches } from 'class-validator';

export class DashboardAnalyticsQueryDto {
  @IsIn(['activity', 'visitType', 'peakHours'])
  chart!: 'activity' | 'visitType' | 'peakHours';

  @IsOptional()
  @IsIn(['all', 'today', 'week', 'month', 'custom'])
  range?: 'all' | 'today' | 'week' | 'month' | 'custom';

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'from must be formatted as YYYY-MM-DD',
  })
  from?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'to must be formatted as YYYY-MM-DD',
  })
  to?: string;
}
