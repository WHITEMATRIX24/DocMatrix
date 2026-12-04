import { SetMetadata } from '@nestjs/common';

export const ALLOW_METRICS_TOKEN_KEY = 'docmatrix.allow_metrics_token';
export const AllowMetricsToken = () => SetMetadata(ALLOW_METRICS_TOKEN_KEY, true);
