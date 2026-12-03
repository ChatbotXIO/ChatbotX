// biome-ignore-all lint/suspicious/noBitwiseOperators: wasm-bindgen glue: unsigned pointers (`>>> 0`) and the object heap
/**
 * The crypto Zalo uses to move message history from the phone to a newly
 * logged-in device ("Đồng bộ tin nhắn"). The algorithms live in Zalo's own
 * WebAssembly build (`zproto-wasm.ts`); this file is a typed port of the
 * wasm-bindgen glue Zalo Web ships with it, reduced to the calls the sync
 * needs. The import names below must match that exact build.
 *
 * Key shapes are whatever the library produces (Curve25519 keys with a type
 * byte); they are passed through untouched.
 */
import { webcrypto } from "node:crypto"
import { ZPROTO_WASM_BASE64 } from "./zproto-wasm"

type ZprotoExports = {
  memory: WebAssembly.Memory
  __wbindgen_export_0: (index: number) => void
  __wbindgen_export_1: (ptr: number, len: number, align: number) => void
  __wbindgen_export_2: (size: number, align: number) => number
  __wbindgen_export_3: (
    ptr: number,
    oldSize: number,
    newSize: number,
    align: number,
  ) => number
  __wbindgen_add_to_stack_pointer: (delta: number) => number
  zprotoEd25519GenerateKeyPair: (retptr: number) => void
  zprotoed25519keypair_publicKey: (ptr: number) => number
  zprotoed25519keypair_privateKey: (ptr: number) => number
  __wbg_zprotoed25519keypair_free: (ptr: number, flag: number) => void
  zprotoSync2CreateMetadataCipher: (retptr: number, ...args: number[]) => void
  zprotosyncmetadatadecrypted_sessionId: (ptr: number) => number
  zprotosyncmetadatadecrypted_plaintext: (ptr: number) => number
  zprotosyncmetadatadecrypted_senderIdentity: (ptr: number) => number
  zprotosyncmetadatadecrypted_sessionRecord: (ptr: number) => number
  __wbg_zprotosyncmetadataencrypted_free: (ptr: number, flag: number) => void
  zprotoSync2DecryptMetadata: (retptr: number, ...args: number[]) => void
  __wbg_zprotosyncmetadatadecrypted_free: (ptr: number, flag: number) => void
  zprotoSync2EncryptMessage: (retptr: number, ...args: number[]) => void
  zprotosyncmessagedecrypted_sessionId: (ptr: number) => number
  zprotosyncmessagedecrypted_plaintext: (ptr: number) => number
  __wbg_zprotosyncmessageencrypted_free: (ptr: number, flag: number) => void
  zprotoSync2DecryptMessage: (retptr: number, ...args: number[]) => void
  __wbg_zprotosyncmessagedecrypted_free: (ptr: number, flag: number) => void
}

export type ZprotoKeyPair = { publicKey: Uint8Array; privateKey: Uint8Array }

export type ZprotoMetadataDecrypted = {
  sessionId: string
  plaintext: Uint8Array
  senderIdentity: Uint8Array
  sessionRecord: Uint8Array
}

/** JS values the wasm side refers to by index (wasm-bindgen's object heap). */
class ObjectHeap {
  private readonly slots: unknown[] = new Array(128).fill(undefined)
  private next: number

  constructor() {
    this.slots.push(undefined, null, true, false)
    this.next = this.slots.length
  }

  get(index: number): unknown {
    return this.slots[index]
  }

  add(value: unknown): number {
    if (this.next === this.slots.length) {
      this.slots.push(this.slots.length + 1)
    }
    const index = this.next
    this.next = this.slots[index] as number
    this.slots[index] = value
    return index
  }

  take(index: number): unknown {
    const value = this.slots[index]
    if (index >= 132) {
      this.slots[index] = this.next
      this.next = index
    }
    return value
  }
}

const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true })
const textEncoder = new TextEncoder()

class Zproto {
  private readonly heap = new ObjectHeap()
  private wasm!: ZprotoExports
  private vectorLength = 0

  async init(): Promise<void> {
    const bytes = Buffer.from(ZPROTO_WASM_BASE64, "base64")
    const { instance } = await WebAssembly.instantiate(bytes, {
      wbg: this.imports(),
    })
    this.wasm = instance.exports as unknown as ZprotoExports
  }

  private bytes(): Uint8Array {
    return new Uint8Array(this.wasm.memory.buffer)
  }

  private view(): DataView {
    return new DataView(this.wasm.memory.buffer)
  }

  private readString(ptr: number, len: number): string {
    const start = ptr >>> 0
    return textDecoder.decode(this.bytes().subarray(start, start + len))
  }

  private passBytes(data: Uint8Array): number {
    const ptr = this.wasm.__wbindgen_export_2(data.length, 1) >>> 0
    this.bytes().set(data, ptr)
    this.vectorLength = data.length
    return ptr
  }

  private passString(value: string): number {
    const encoded = textEncoder.encode(value)
    const ptr = this.wasm.__wbindgen_export_2(encoded.length, 1) >>> 0
    this.bytes().set(encoded, ptr)
    this.vectorLength = encoded.length
    return ptr
  }

  /** Runs a wasm call that writes `[value, error, isError]` at `retptr`. */
  private call<T>(run: (retptr: number) => void, read: (ptr: number) => T): T {
    const retptr = this.wasm.__wbindgen_add_to_stack_pointer(-16)
    try {
      run(retptr)
      const view = this.view()
      const value = view.getInt32(retptr, true)
      const error = view.getInt32(retptr + 4, true)
      if (view.getInt32(retptr + 8, true)) {
        throw this.heap.take(error)
      }
      return read(value)
    } finally {
      this.wasm.__wbindgen_add_to_stack_pointer(16)
    }
  }

  private takeBytes(index: number): Uint8Array {
    return (this.heap.take(index) as Uint8Array).slice()
  }

  private passAll(values: Uint8Array[]): number[] {
    return values.flatMap((value) => {
      const ptr = this.passBytes(value)
      return [ptr, this.vectorLength]
    })
  }

  generateKeyPair(): ZprotoKeyPair {
    return this.call(
      (retptr) => this.wasm.zprotoEd25519GenerateKeyPair(retptr),
      (ptr) => {
        const pair = {
          publicKey: this.takeBytes(
            this.wasm.zprotoed25519keypair_publicKey(ptr),
          ),
          privateKey: this.takeBytes(
            this.wasm.zprotoed25519keypair_privateKey(ptr),
          ),
        }
        this.wasm.__wbg_zprotoed25519keypair_free(ptr >>> 0, 0)
        return pair
      },
    )
  }

  /** The phone side of a session; used by tests to check the receiving side. */
  createMetadataCipher(input: {
    plaintext: Uint8Array
    senderIdentity: ZprotoKeyPair
    receiverIdentityPublic: Uint8Array
    receiverEphemeralPublic: Uint8Array
  }): { ciphertext: Uint8Array; sessionRecord: Uint8Array } {
    const args = this.passAll([
      input.plaintext,
      input.senderIdentity.publicKey,
      input.senderIdentity.privateKey,
      input.receiverIdentityPublic,
      input.receiverEphemeralPublic,
    ])
    return this.call(
      (retptr) =>
        this.wasm.zprotoSync2CreateMetadataCipher(retptr, ...args, 0, 0),
      (ptr) => {
        const result = {
          ciphertext: this.takeBytes(
            this.wasm.zprotosyncmetadatadecrypted_plaintext(ptr),
          ),
          sessionRecord: this.takeBytes(
            this.wasm.zprotosyncmetadatadecrypted_sessionRecord(ptr),
          ),
        }
        this.wasm.__wbg_zprotosyncmetadataencrypted_free(ptr >>> 0, 0)
        return result
      },
    )
  }

  decryptMetadata(input: {
    ciphertext: Uint8Array
    identity: ZprotoKeyPair
    ephemeralPrivate: Uint8Array
  }): ZprotoMetadataDecrypted {
    const args = this.passAll([
      input.ciphertext,
      input.identity.publicKey,
      input.identity.privateKey,
      input.ephemeralPrivate,
    ])
    return this.call(
      (retptr) => this.wasm.zprotoSync2DecryptMetadata(retptr, ...args, 0, 0),
      (ptr) => {
        const result = {
          sessionId: this.heap.take(
            this.wasm.zprotosyncmetadatadecrypted_sessionId(ptr),
          ) as string,
          plaintext: this.takeBytes(
            this.wasm.zprotosyncmetadatadecrypted_plaintext(ptr),
          ),
          senderIdentity: this.takeBytes(
            this.wasm.zprotosyncmetadatadecrypted_senderIdentity(ptr),
          ),
          sessionRecord: this.takeBytes(
            this.wasm.zprotosyncmetadatadecrypted_sessionRecord(ptr),
          ),
        }
        this.wasm.__wbg_zprotosyncmetadatadecrypted_free(ptr >>> 0, 0)
        return result
      },
    )
  }

  /** The phone side of a message batch; used by tests. */
  encryptMessage(plaintext: Uint8Array, sessionRecord: Uint8Array): Uint8Array {
    const args = this.passAll([plaintext, sessionRecord])
    return this.call(
      (retptr) => this.wasm.zprotoSync2EncryptMessage(retptr, ...args),
      (ptr) => {
        const ciphertext = this.takeBytes(
          this.wasm.zprotosyncmessagedecrypted_plaintext(ptr),
        )
        this.wasm.__wbg_zprotosyncmessageencrypted_free(ptr >>> 0, 0)
        return ciphertext
      },
    )
  }

  decryptMessage(
    ciphertext: Uint8Array,
    sessionRecord: Uint8Array,
  ): Uint8Array {
    const args = this.passAll([ciphertext, sessionRecord])
    return this.call(
      (retptr) => this.wasm.zprotoSync2DecryptMessage(retptr, ...args),
      (ptr) => {
        const plaintext = this.takeBytes(
          this.wasm.zprotosyncmessagedecrypted_plaintext(ptr),
        )
        this.wasm.__wbg_zprotosyncmessagedecrypted_free(ptr >>> 0, 0)
        return plaintext
      },
    )
  }

  /** The host functions the wasm build imports, under its exact names. */
  private imports(): Record<string, (...args: number[]) => unknown> {
    const heap = this.heap
    const get = (index: number) => heap.get(index) as never
    const add = (value: unknown) => heap.add(value)
    const guarded =
      (run: (...args: number[]) => unknown) =>
      (...args: number[]) => {
        try {
          return run(...args)
        } catch (error) {
          this.wasm.__wbindgen_export_0(add(error))
        }
      }
    return {
      __wbindgen_object_drop_ref: (index) => {
        heap.take(index)
      },
      __wbindgen_object_clone_ref: (index) => add(heap.get(index)),
      __wbindgen_string_new: (ptr, len) => add(this.readString(ptr, len)),
      __wbindgen_number_new: (value) => add(value),
      __wbindgen_memory: () => add(this.wasm.memory),
      __wbindgen_is_object: (index) => {
        const value = heap.get(index)
        return typeof value === "object" && value !== null
      },
      __wbindgen_is_string: (index) => typeof heap.get(index) === "string",
      __wbindgen_is_function: (index) => typeof heap.get(index) === "function",
      __wbindgen_is_undefined: (index) => heap.get(index) === undefined,
      __wbindgen_throw: (ptr, len) => {
        throw new Error(this.readString(ptr, len))
      },
      __wbg_new_78feb108b6472713: () => add([]),
      __wbg_new_405e22f390576ce2: () => add({}),
      __wbg_new_8a6f238a6ece86ea: () => add(new Error("zproto")),
      __wbg_push_737cfc8c1432c2c6: (array, value) =>
        (get(array) as unknown[]).push(heap.get(value)),
      __wbg_apply_36be6a55257c99bf: guarded((fn, self, args) =>
        add(
          (get(fn) as (...a: unknown[]) => unknown).apply(
            heap.get(self),
            get(args) as unknown[],
          ),
        ),
      ),
      __wbg_call_672a4d21634d4a24: guarded((fn, self) =>
        add((get(fn) as (this: unknown) => unknown).call(heap.get(self))),
      ),
      __wbg_call_7cccdd69e0791ae2: guarded((fn, self, arg) =>
        add(
          (get(fn) as (this: unknown, a: unknown) => unknown).call(
            heap.get(self),
            heap.get(arg),
          ),
        ),
      ),
      __wbg_buffer_609cc3eee51ed158: (index) =>
        add((get(index) as WebAssembly.Memory).buffer),
      __wbg_newwithbyteoffsetandlength_d97e637ebe145a9a: (
        buffer,
        offset,
        length,
      ) =>
        add(
          new Uint8Array(
            get(buffer) as ArrayBuffer,
            offset >>> 0,
            length >>> 0,
          ),
        ),
      __wbg_new_a12002a7f91c75be: (index) =>
        add(new Uint8Array(get(index) as ArrayBuffer)),
      __wbg_newwithlength_a381634e90c276d4: (length) =>
        add(new Uint8Array(length >>> 0)),
      __wbg_subarray_aa9065fa9dc5df96: (array, start, end) =>
        add((get(array) as Uint8Array).subarray(start >>> 0, end >>> 0)),
      __wbg_set_65595bdd868b3009: (target, source, offset) => {
        ;(get(target) as Uint8Array).set(
          get(source) as Uint8Array,
          offset >>> 0,
        )
      },
      __wbg_set_3f1d0b984ed272ed: (target, key, value) => {
        ;(get(target) as Record<string, unknown>)[heap.take(key) as string] =
          heap.take(value)
      },
      __wbg_stack_0ed75d68575b0f3c: (retptr, error) => {
        const ptr = this.passString(String((get(error) as Error).stack ?? ""))
        const view = this.view()
        view.setInt32(retptr + 4, this.vectorLength, true)
        view.setInt32(retptr, ptr, true)
      },
      __wbg_error_7534b8e9a36f1ab4: (ptr, len) => {
        this.wasm.__wbindgen_export_1(ptr, len, 1)
      },
      __wbg_newnoargs_105ed471475aaf50: (ptr, len) =>
        add(new Function(this.readString(ptr, len))),
      __wbg_static_accessor_GLOBAL_88a902d13a557d07: () => add(globalThis),
      __wbg_static_accessor_GLOBAL_THIS_56578be7e9f832b0: () => add(globalThis),
      __wbg_static_accessor_WINDOW_5de37043a91a9c40: () => 0,
      __wbg_static_accessor_SELF_37c5d418e4bf5819: () => 0,
      __wbg_crypto_ed58b8e10a292839: () => add(webcrypto),
      __wbg_msCrypto_0a36e2ec3a343d26: () => add(undefined),
      __wbg_process_5c1d670bc53614b8: () => add(undefined),
      __wbg_versions_c71aa1626a93e0a1: () => add(undefined),
      __wbg_node_02999533c4ea02e3: () => add(undefined),
      __wbg_require_79b1e9274cde3c87: guarded(() => {
        throw new Error("require is not available")
      }),
      __wbg_getRandomValues_bcb4912f16000dc4: guarded((cryptoIndex, array) => {
        ;(get(cryptoIndex) as Crypto).getRandomValues(get(array) as Uint8Array)
      }),
      __wbg_randomFillSync_ab2cfe79ebbf2740: guarded(() => {
        throw new Error("randomFillSync is not available")
      }),
    }
  }
}

let loaded: Promise<Zproto> | null = null

/** The library, loaded once per process. */
export const loadZproto = (): Promise<Zproto> => {
  loaded ??= (async () => {
    const zproto = new Zproto()
    await zproto.init()
    return zproto
  })()
  loaded.catch(() => {
    loaded = null
  })
  return loaded
}

export type { Zproto }
