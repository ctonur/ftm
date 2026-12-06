import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { User } from '../../generated/prisma/client.js';
import { UserRole } from '../../generated/prisma/enums.js';
import { AppException, ErrorCode } from '../common/errors.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AppRole, VerifiedPrincipal } from '../common/identity.js';

const ROLE_RANK: Record<AppRole, number> = { CITIZEN: 0, REVIEWER: 1, ADMIN: 2 };

/** Avoid a DB write on every request: refresh the profile snapshot at most this often. */
const PROFILE_SYNC_INTERVAL_MS = 5 * 60 * 1000;

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Maps a VERIFIED token principal to a local user row (just-in-time provisioning).
   * The only lookup key is the token's `sub` – nothing the client sends in headers/body is used.
   *
   * - First login: creates the user.
   * - Existing user: refreshes the profile snapshot (email, name, provider, role) periodically.
   * - Email collision with a different, already-linked subject → 409 (never silently merge accounts).
   */
  async resolvePrincipal(p: VerifiedPrincipal): Promise<User> {
    const existing = await this.prisma.user.findUnique({ where: { externalSubject: p.subject } });
    const snapshot = this.snapshot(p);

    if (existing) {
      if (existing.deletedAt) {
        throw new AppException(ErrorCode.FORBIDDEN, 'This account has been deactivated.', HttpStatus.FORBIDDEN);
      }
      const stale = !existing.lastLoginAt || Date.now() - existing.lastLoginAt.getTime() > PROFILE_SYNC_INTERVAL_MS;
      const changed =
        existing.role !== snapshot.role ||
        existing.identityProvider !== snapshot.identityProvider ||
        (snapshot.email !== null && existing.email !== snapshot.email);
      if (!stale && !changed) return existing;
      return this.prisma.user.update({
        where: { id: existing.id },
        data: {
          ...(snapshot.email ? { email: snapshot.email, emailVerified: snapshot.emailVerified } : {}),
          fullName: snapshot.fullName,
          role: snapshot.role,
          identityProvider: snapshot.identityProvider,
          lastLoginAt: new Date(),
        },
      });
    }

    if (!snapshot.email) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Token has no e-mail claim; cannot create an account.', HttpStatus.FORBIDDEN);
    }

    // Legacy rows (created before Phase 3, external_subject IS NULL) can be claimed ONLY with an
    // e-mail address the identity provider has verified. An unverified e-mail (e.g. self-registration
    // without e-mail verification) must never take over an existing row → falls through to 409.
    if (snapshot.emailVerified) {
      const legacy = await this.prisma.user.findFirst({
        where: { email: snapshot.email, externalSubject: null, deletedAt: null },
      });
      if (legacy) {
        const linked = await this.prisma.user.updateMany({
          where: { id: legacy.id, externalSubject: null }, // guard against a concurrent claim
          data: {
            externalSubject: p.subject,
            emailVerified: true,
            fullName: snapshot.fullName,
            role: snapshot.role,
            identityProvider: snapshot.identityProvider,
            lastLoginAt: new Date(),
          },
        });
        if (linked.count === 1) {
          await this.prisma.auditLog.create({
            data: {
              action: 'user.linked_to_identity',
              entityType: 'user',
              entityId: legacy.id,
              actorId: legacy.id,
              metadata: { identityProvider: snapshot.identityProvider ?? 'local', reason: 'legacy_row_verified_email' },
            },
          });
          this.logger.log({ userId: legacy.id }, 'Legacy user linked to identity-provider subject (verified e-mail)');
          return (await this.prisma.user.findUnique({ where: { id: legacy.id } }))!;
        }
      }
    }

    try {
      const created = await this.prisma.user.create({
        data: {
          externalSubject: p.subject,
          email: snapshot.email,
          emailVerified: snapshot.emailVerified,
          fullName: snapshot.fullName,
          role: snapshot.role,
          identityProvider: snapshot.identityProvider,
          lastLoginAt: new Date(),
        },
      });
      this.logger.log({ userId: created.id, idp: snapshot.identityProvider ?? 'local' }, 'User provisioned from identity provider');
      return created;
    } catch (err) {
      // Concurrent first requests for the same subject: the other one won – use its row.
      const raced = await this.prisma.user.findUnique({ where: { externalSubject: p.subject } });
      if (raced) return raced;
      if ((err as { code?: string }).code === 'P2002') {
        throw new AppException(
          ErrorCode.CONFLICT,
          'An account with this e-mail already exists and is linked to a different login.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }
  }

  findActiveById(id: string): Promise<User | null> {
    return this.prisma.user.findFirst({ where: { id, deletedAt: null } });
  }

  private snapshot(p: VerifiedPrincipal) {
    const top = [...p.roles].sort((a, b) => ROLE_RANK[b] - ROLE_RANK[a])[0] ?? 'CITIZEN';
    return {
      email: p.email?.trim().toLowerCase() || null,
      emailVerified: p.emailVerified,
      fullName: (p.name?.trim() || p.email || 'Kullanıcı').slice(0, 200),
      role: UserRole[top],
      identityProvider: p.identityProvider,
    };
  }
}
