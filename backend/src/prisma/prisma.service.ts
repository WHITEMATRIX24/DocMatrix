import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit() {
    const maxRetries = 5;
    const retryDelayMs = 2500;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this.$connect();
        if (process.env.NODE_ENV === 'production') {
          const roles = await this.$queryRaw<Array<{ unsafe: boolean }>>`SELECT
            (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls OR has_schema_privilege(current_user,'public','CREATE') OR EXISTS (
              SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='public' AND c.relkind='r' AND pg_has_role(current_user,c.relowner,'USAGE')
            )) AS unsafe FROM pg_roles r WHERE r.rolname=current_user`;
          if (!roles.length || roles[0]?.unsafe) throw new Error('Production runtime requires a restricted non-owner database role.');
        }
        this.logger.log('Successfully connected to the database.');
        return;
      } catch (err: any) {
        this.logger.warn(
          `Database connection attempt ${attempt}/${maxRetries} failed (connection unavailable). Waking up cloud database...`,
        );
        if (attempt === maxRetries) {
          this.logger.error('Could not connect to database after maximum retries.');
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
