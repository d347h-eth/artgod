import { request } from "node:https";
import type {
    AcceptedOperation,
    AcceptOperationInput,
    ApplicationAuthorityPort,
    ApplicationSessionValidationPort,
    ValidateApplicationSessionInput,
    ValidatedApplicationSession,
} from "@artgod/shared/security/application-authority";
import { ApplicationAuthorizationError } from "@artgod/shared/security/application-authority";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";
import {
    runtimeClientTls,
    type RuntimeBootstrap,
} from "@artgod/shared/security/runtime-bootstrap";

export class NativeApplicationAuthority
    implements ApplicationAuthorityPort, ApplicationSessionValidationPort
{
    constructor(private readonly bootstrap: RuntimeBootstrap) {}

    async accept(input: AcceptOperationInput): Promise<AcceptedOperation> {
        const response = await this.post(
            RUNTIME_SECURITY.routes.authorityAccept,
            input,
        );
        if (!response || typeof response !== "object")
            throw new ApplicationAuthorizationError();
        const receipt = response as AcceptedOperation;
        if (
            receipt.epoch !== this.bootstrap.epoch ||
            receipt.operationId !== input.operationId ||
            receipt.action !== input.action ||
            receipt.resource !== input.resource ||
            receipt.payloadDigest !== input.payloadDigest ||
            typeof receipt.principalId !== "string" ||
            !receipt.principalId ||
            typeof receipt.sessionHandle !== "string" ||
            !receipt.sessionHandle ||
            !Number.isFinite(Date.parse(receipt.acceptedAt))
        ) {
            throw new ApplicationAuthorizationError();
        }
        return Object.freeze(receipt);
    }

    async validate(
        input: ValidateApplicationSessionInput,
    ): Promise<ValidatedApplicationSession> {
        const response = await this.post(
            RUNTIME_SECURITY.routes.authorityValidate,
            input,
        );
        if (!response || typeof response !== "object")
            throw new ApplicationAuthorizationError();
        const session = response as ValidatedApplicationSession;
        if (
            session.epoch !== this.bootstrap.epoch ||
            session.action !== input.action ||
            typeof session.sessionHandle !== "string" ||
            !session.sessionHandle
        ) {
            throw new ApplicationAuthorizationError();
        }
        return Object.freeze({
            sessionHandle: session.sessionHandle,
            epoch: session.epoch,
            action: session.action,
        });
    }

    private async post(
        route: string,
        input: AcceptOperationInput | ValidateApplicationSessionInput,
    ): Promise<unknown> {
        const response = await new Promise<unknown>((resolve, reject) => {
            const body = JSON.stringify(input);
            const req = request(
                new URL(route, this.bootstrap.authority.url),
                {
                    ...runtimeClientTls(
                        this.bootstrap,
                        this.bootstrap.authority.serverName,
                    ),
                    method: "POST",
                    agent: false,
                    timeout: 5_000,
                    headers: {
                        "content-type": "application/json",
                        "content-length": Buffer.byteLength(body),
                    },
                },
                (res) => {
                    let bytes = 0;
                    const chunks: Buffer[] = [];
                    res.on("data", (chunk: Buffer) => {
                        bytes += chunk.length;
                        if (bytes > RUNTIME_SECURITY.limits.requestBodyBytes) {
                            res.destroy(
                                new Error("Authority response exceeds limit"),
                            );
                        } else chunks.push(chunk);
                    });
                    res.on("error", reject);
                    res.on("end", () => {
                        if (res.statusCode !== 200) {
                            reject(
                                new ApplicationAuthorizationError(
                                    res.statusCode === 403 ? 403 : 401,
                                ),
                            );
                            return;
                        }
                        try {
                            resolve(
                                JSON.parse(
                                    Buffer.concat(chunks).toString("utf8"),
                                ),
                            );
                        } catch {
                            reject(new ApplicationAuthorizationError());
                        }
                    });
                },
            );
            req.on("timeout", () =>
                req.destroy(new Error("Authority request timed out")),
            );
            req.on("error", () => reject(new ApplicationAuthorizationError()));
            req.end(body);
        });
        return response;
    }
}
