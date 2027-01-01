import type { Readable } from "node:stream"
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandInput,
  PutObjectCommand,
  type PutObjectCommandInput,
  S3Client,
} from "@aws-sdk/client-s3"
import { AwsClient } from "aws4fetch"
import { keys } from "../keys"
import { buildCopySource } from "./copy-source"
import { toStoredContentHeaders } from "./mime-type"
import { encodeStorageKey } from "./storage-key"

const env = keys()

/** How long a URL from `getPresignedUpload` accepts the PUT. */
export const PRESIGNED_UPLOAD_TTL_SECONDS = 5 * 60

export class Uploader {
  readonly #client: S3Client
  readonly #bucketName: string

  static instance: Uploader

  constructor() {
    this.#client = new S3Client({
      endpoint: env.S3_ENDPOINT,
      credentials:
        env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
          ? {
              accessKeyId: env.S3_ACCESS_KEY_ID,
              secretAccessKey: env.S3_SECRET_ACCESS_KEY,
            }
          : undefined,
      region: env.S3_REGION,
      forcePathStyle: Boolean(env.S3_ENDPOINT),
    })
    this.#bucketName = env.S3_BUCKET
  }

  get client(): S3Client {
    return this.#client
  }

  get bucketName(): string {
    return this.#bucketName
  }

  get accessKeyId(): string {
    return env.S3_ACCESS_KEY_ID ?? ""
  }

  get endpoint(): string | undefined {
    return env.S3_ENDPOINT
  }
  get region(): string {
    return env.S3_REGION
  }

  get secretAccessKey(): string {
    return env.S3_SECRET_ACCESS_KEY ?? ""
  }

  static getInstance(): Uploader {
    if (!Uploader.instance) {
      Uploader.instance = new Uploader()
    }
    return Uploader.instance
  }

  async putObject(
    path: string,
    body: string | Uint8Array | Buffer | Readable,
    options?: Partial<PutObjectCommandInput>,
    abortSignal?: AbortSignal,
  ) {
    const command = new PutObjectCommand({
      Bucket: this.#bucketName,
      Key: path,
      Body: body,
      ...options,
      ...toStoredContentHeaders({
        contentType: options?.ContentType,
        contentDisposition: options?.ContentDisposition,
      }),
    })

    return await this.#client.send(
      command,
      abortSignal ? { abortSignal } : undefined,
    )
  }

  /**
   * With `contentType` the link accepts only a PUT that sends that exact
   * `Content-Type`; without one it signs no headers besides the host.
   */
  async getPresignedUpload(
    filePath: string,
    options: { contentType?: string } = {},
  ): Promise<string> {
    const client = new AwsClient({
      service: "s3",
      region: env.S3_REGION,
      accessKeyId: env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
    })
    const { contentType } = options

    return (
      await client.sign(
        new Request(
          `${env.S3_ENDPOINT}/${env.S3_BUCKET}/${encodeStorageKey(filePath)}?X-Amz-Expires=${PRESIGNED_UPLOAD_TTL_SECONDS}`,
          {
            method: "PUT",
            ...(contentType === undefined
              ? {}
              : { headers: { "Content-Type": contentType } }),
          },
        ),
        {
          // aws4fetch leaves `content-type` unsigned unless asked to sign all headers.
          aws: { signQuery: true, allHeaders: true },
        },
      )
    ).url.toString()
  }

  async getPresignedDownload(
    filePath: string,
    expiresInSeconds = 60 * 60,
  ): Promise<string> {
    const client = new AwsClient({
      service: "s3",
      region: env.S3_REGION,
      accessKeyId: env.S3_ACCESS_KEY_ID ?? "",
      secretAccessKey: env.S3_SECRET_ACCESS_KEY ?? "",
    })

    return (
      await client.sign(
        new Request(
          `${env.S3_ENDPOINT}/${env.S3_BUCKET}/${encodeStorageKey(filePath)}?X-Amz-Expires=${expiresInSeconds}`,
          {
            method: "GET",
          },
        ),
        {
          aws: { signQuery: true },
        },
      )
    ).url.toString()
  }

  async headObject(path: string) {
    const command = new HeadObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: path,
    })

    return await this.#client.send(command)
  }

  async getObject(path: string): Promise<Buffer> {
    const command = new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: path,
    })

    const response = await this.#client.send(command)

    if (!response.Body) {
      throw new Error(`No body found for object: ${path}`)
    }

    // Convert stream to buffer
    const chunks: Uint8Array[] = []
    const stream = response.Body as Readable

    return new Promise((resolve, reject) => {
      stream.on("data", (chunk) => chunks.push(chunk))
      stream.on("error", reject)
      stream.on("end", () => resolve(Buffer.concat(chunks)))
    })
  }

  /**
   * The first `length` bytes of an object (a ranged read), to check what a file
   * really is without downloading it. `ifMatch` reads only while the ETag is
   * still that value (`PreconditionFailed` otherwise), as in `getObjectStream`.
   */
  async getObjectHead(
    path: string,
    length: number,
    options: { ifMatch?: string } = {},
  ): Promise<Buffer> {
    const command = new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: path,
      Range: `bytes=0-${length - 1}`,
      IfMatch: options.ifMatch,
    })
    const response = await this.#client.send(command)
    if (!response.Body) {
      throw new Error(`No body found for object: ${path}`)
    }
    return Buffer.from(await response.Body.transformToByteArray())
  }

  /**
   * `ifMatch` reads the object only while its ETag is still that value; any
   * other object state fails with S3's `PreconditionFailed` (412), so a file
   * replaced after it was checked is never read.
   */
  async getObjectStream(
    path: string,
    options: { ifMatch?: string } = {},
  ): Promise<{ stream: Readable; contentLength?: number }> {
    const command = new GetObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: path,
      IfMatch: options.ifMatch,
    })

    const response = await this.#client.send(command)
    if (!response.Body) {
      throw new Error(`No body found for object: ${path}`)
    }
    return {
      stream: response.Body as Readable,
      contentLength: response.ContentLength,
    }
  }

  /**
   * `ifMatch` copies only while the source's ETag is still that value
   * (`x-amz-copy-source-if-match`); a source replaced after it was checked
   * fails with `PreconditionFailed` (412) and nothing is written.
   *
   * The copy is stored with the type `putObject` would use, always written
   * explicitly: the ETag covers the bytes only, so the source's headers can
   * change after they were read.
   */
  async copyObject(
    sourcePath: string,
    destinationPath: string,
    options: { ifMatch?: string } = {},
  ) {
    const head = await this.headObject(sourcePath)
    const command = new CopyObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: destinationPath,
      CopySource: buildCopySource(sourcePath, env.S3_BUCKET, env.S3_ENDPOINT),
      CopySourceIfMatch: options.ifMatch ?? head.ETag,
      MetadataDirective: "REPLACE",
      ...toStoredContentHeaders({
        contentType: head.ContentType,
        contentDisposition: head.ContentDisposition,
      }),
      CacheControl: head.CacheControl,
      ContentEncoding: head.ContentEncoding,
      ContentLanguage: head.ContentLanguage,
      Expires: head.Expires,
      Metadata: head.Metadata,
    })

    return await this.#client.send(command)
  }

  async deleteObject(path: string) {
    const command = new DeleteObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: path,
    })
    return await this.#client.send(command)
  }

  async listObjects(
    prefix: string,
    options: Partial<ListObjectsV2CommandInput> = {},
  ) {
    const command = new ListObjectsV2Command({
      ...options,
      Bucket: env.S3_BUCKET,
      Prefix: prefix,
    })
    return await this.#client.send(command)
  }
}

export const uploader = Uploader.getInstance()
