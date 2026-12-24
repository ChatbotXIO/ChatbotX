"use client"

import { Component, type ReactNode } from "react"

type ChannelHealthBoundaryProps = {
  children: ReactNode
  fallback: ReactNode
}

type ChannelHealthBoundaryState = { hasError: boolean }

/**
 * Contains a health panel that fails to render (an unexpected channel answer),
 * so it shows the fallback instead of taking the settings sheet or the
 * Messenger / Instagram tab down with it.
 */
export class ChannelHealthBoundary extends Component<
  ChannelHealthBoundaryProps,
  ChannelHealthBoundaryState
> {
  state: ChannelHealthBoundaryState = { hasError: false }

  static getDerivedStateFromError(): ChannelHealthBoundaryState {
    return { hasError: true }
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children
  }
}
